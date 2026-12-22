import { Readable } from "node:stream";

import {
	AudioPlayerStatus,
	EndBehaviorType,
	NoSubscriberBehavior,
	StreamType,
	VoiceConnectionStatus,
	createAudioPlayer,
	createAudioResource,
	entersState,
	joinVoiceChannel,
} from "@discordjs/voice";
import type { AudioPlayer, VoiceConnection } from "@discordjs/voice";
import { Events, PermissionFlagsBits } from "discord.js";
import type { Client, VoiceBasedChannel, VoiceState } from "discord.js";
import OpusScript from "opusscript";

import type { LoggerPort } from "../../observability/ports/logger-port";
import type { VoiceChannelRef } from "../domain/voice-event";
import type { VoicePcm } from "../ports/speech-port";
import type { VoiceGatewayPort, VoiceLink, VoiceLinkHandlers } from "../ports/voice-gateway-port";
import { LISTEN_SAMPLE_RATE } from "./speech-cpp-listener";
import type { SpeechCppListener, SpeechListenerHandlers } from "./speech-cpp-listener";

const PLAY_SAMPLE_RATE = 48_000;
const PLAY_CHANNELS = 2;
// Discordの音声は20msごとのOpusフレームで送る。
const FRAME_SAMPLES = 960;
const FRAME_BYTES = FRAME_SAMPLES * PLAY_CHANNELS * 2;
const READY_TIMEOUT_MS = 20_000;
const RECONNECT_GRACE_MS = 5_000;
// @discordjs/voice は人がいるVCに後から入ると復号に失敗し続けることがあり、自分では立ち直らない。
const DECRYPT_FAILURE_RECOVERY_MS = 5_000;
const DECRYPT_FAILURE_MESSAGE = "Failed to decrypt a packet";
// 音量の変更がすぐ聞こえるよう、先に用意しておくフレームを少なくする（1つ20ms）。
const PLAYBACK_BUFFERED_FRAMES = 2;

type GatewayOptions = Readonly<{
	silenceMs: number;
	openListener: (handlers: SpeechListenerHandlers) => SpeechCppListener;
	logger: LoggerPort;
	now: () => number;
}>;

export class DiscordVoiceGateway implements VoiceGatewayPort {
	constructor(
		private readonly client: Client,
		private readonly options: GatewayOptions,
	) {}

	async resolveChannel(channelId: string): Promise<VoiceChannelRef> {
		const channel = await this.#fetchVoiceChannel(channelId);
		const me = channel.guild.members.me;
		if (
			!channel.joinable ||
			me == null ||
			!channel.permissionsFor(me).has(PermissionFlagsBits.Speak)
		) {
			throw new Error(`The bot cannot connect to or speak in voice channel ${channelId}.`);
		}
		return { guildId: channel.guild.id, channelId: channel.id, name: channel.name };
	}

	async findUserChannel(userId: string): Promise<VoiceChannelRef> {
		for (const guild of this.client.guilds.cache.values()) {
			const channelId = guild.voiceStates.cache.get(userId)?.channelId;
			if (channelId != null) return await this.resolveChannel(channelId);
		}
		throw new Error(`User ${userId} is not in a voice channel the bot can see.`);
	}

	async connect(
		channelRef: VoiceChannelRef,
		handlers: VoiceLinkHandlers,
		options: Readonly<{ muted: boolean }>,
	): Promise<VoiceLink> {
		const link = new DiscordVoiceLink(
			this.client,
			await this.#fetchVoiceChannel(channelRef.channelId),
			handlers,
			this.options,
			options.muted,
		);
		await link.open();
		return link;
	}

	async speakerName(channel: VoiceChannelRef, userId: string): Promise<string> {
		const guild = await this.client.guilds.fetch(channel.guildId);
		return (await guild.members.fetch(userId)).displayName;
	}

	async #fetchVoiceChannel(channelId: string): Promise<VoiceBasedChannel> {
		const channel = await this.client.channels.fetch(channelId);
		if (channel == null || !channel.isVoiceBased()) {
			throw new Error(`Channel ${channelId} is not a voice channel.`);
		}
		return channel;
	}
}

class DiscordVoiceLink implements VoiceLink {
	readonly #player: AudioPlayer;
	readonly #encoder = new OpusScript(PLAY_SAMPLE_RATE, PLAY_CHANNELS, OpusScript.Application.VOIP);
	// Discordの音声を受信している話者。
	readonly #receiving = new Set<string>();
	readonly #listeners = new Map<string, SpeechCppListener>();
	readonly #onVoiceState: (oldState: VoiceState, newState: VoiceState) => void;
	#connection: VoiceConnection | undefined;
	#playing: PromiseWithResolvers<boolean> | undefined;
	#decryptFailingSince: number | undefined;
	#reconnecting = false;
	#closed = false;
	#muted: boolean;
	#volume = 1;

	constructor(
		private readonly client: Client,
		private readonly channel: VoiceBasedChannel,
		private readonly handlers: VoiceLinkHandlers,
		private readonly options: GatewayOptions,
		muted: boolean,
	) {
		this.#muted = muted;
		this.#player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Play } });
		this.#player.on(AudioPlayerStatus.Idle, () => {
			this.#playing?.resolve(true);
			this.#playing = undefined;
		});
		this.#player.on("error", (error) => {
			options.logger.error("voice.playback.error", { error });
		});
		this.#onVoiceState = (oldState, newState) => {
			if (oldState.channelId === channel.id || newState.channelId === channel.id) {
				handlers.onHumanCount(this.humanCount);
			}
		};
	}

	get humanCount(): number {
		return this.channel.members.filter((member) => !member.user.bot).size;
	}

	async open(): Promise<void> {
		this.client.on(Events.VoiceStateUpdate, this.#onVoiceState);
		try {
			await this.#join();
		} catch (error: unknown) {
			this.disconnect();
			throw error;
		}
	}

	play(audio: VoicePcm): Promise<boolean> {
		this.#playing?.resolve(false);
		const playing = Promise.withResolvers<boolean>();
		this.#playing = playing;
		this.#player.play(createAudioResource(this.#frames(audio.pcm), { inputType: StreamType.Opus }));
		return playing.promise;
	}

	setVolume(volume: number): void {
		this.#volume = Math.min(1, Math.max(0, volume));
	}

	ongoingSpeech(userId: string): string {
		return this.#listeners.get(userId)?.ongoingText ?? "";
	}

	stop(): void {
		const playing = this.#playing;
		this.#playing = undefined;
		this.#player.stop(true);
		playing?.resolve(false);
	}

	setMuted(muted: boolean): void {
		this.#muted = muted;
		this.#connection?.rejoin({ channelId: this.channel.id, selfDeaf: false, selfMute: muted });
	}

	disconnect(): void {
		this.#closed = true;
		this.client.off(Events.VoiceStateUpdate, this.#onVoiceState);
		this.stop();
		for (const listener of this.#listeners.values()) listener.close();
		this.#listeners.clear();
		this.#destroyConnection();
	}

	async #join(): Promise<void> {
		const connection = joinVoiceChannel({
			channelId: this.channel.id,
			guildId: this.channel.guild.id,
			adapterCreator: this.channel.guild.voiceAdapterCreator,
			selfDeaf: false,
			selfMute: this.#muted,
			debug: true,
		});
		this.#connection = connection;
		connection.on("debug", (message) => {
			if (message.includes(DECRYPT_FAILURE_MESSAGE)) this.#onDecryptFailure();
		});
		connection.on("error", (error) => {
			this.options.logger.error("voice.connection.error", { error });
		});
		connection.on(VoiceConnectionStatus.Disconnected, () => {
			void this.#onDisconnected(connection);
		});
		await entersState(connection, VoiceConnectionStatus.Ready, READY_TIMEOUT_MS);
		connection.subscribe(this.#player);
		connection.receiver.speaking.on("start", (userId) => {
			this.#listen(connection, userId);
		});
	}

	#listen(connection: VoiceConnection, userId: string): void {
		if (this.#receiving.has(userId) || (this.channel.members.get(userId)?.user.bot ?? true)) return;
		this.#receiving.add(userId);
		if (!this.#listeners.has(userId)) this.#openListener(userId);
		// Discordの音声は48kHzステレオだが、Opusは復号時に任意のレートとチャンネル数へ変換できる。
		const decoder = new OpusScript(LISTEN_SAMPLE_RATE, 1, OpusScript.Application.VOIP);
		const stream = connection.receiver.subscribe(userId, {
			end: { behavior: EndBehaviorType.AfterSilence, duration: this.options.silenceMs },
		});
		stream.on("data", (packet: Buffer) => {
			this.#decryptFailingSince = undefined;
			try {
				this.#listeners.get(userId)?.append(decoder.decode(packet));
			} catch (error: unknown) {
				this.options.logger.warn("voice.decode.failed", { userId, error });
			}
		});
		stream.on("error", (error) => {
			this.options.logger.warn("voice.receive.error", { userId, error });
		});
		stream.once("close", () => {
			this.#receiving.delete(userId);
			decoder.delete();
		});
	}

	// 話者ごとに1本つなぎ、VCを出るまで使い続ける。途切れたら、その人が次に話し始めた時につなぎ直す。
	#openListener(userId: string): void {
		const listener = this.options.openListener({
			onSpeechStarted: () => this.handlers.onSpeechStarted(userId),
			onSegment: (segment) => this.handlers.onSegment(userId, segment),
			onFailed: (error) => {
				this.options.logger.error("voice.listener.failed", { userId, error });
				this.#listeners.delete(userId);
			},
		});
		this.#listeners.set(userId, listener);
	}

	#onDecryptFailure(): void {
		const now = this.options.now();
		this.#decryptFailingSince ??= now;
		if (this.#reconnecting || now - this.#decryptFailingSince < DECRYPT_FAILURE_RECOVERY_MS) return;
		this.options.logger.warn("voice.decrypt.recovering", { channelId: this.channel.id });
		void this.#reconnect();
	}

	async #reconnect(): Promise<void> {
		this.#reconnecting = true;
		this.#decryptFailingSince = undefined;
		this.#destroyConnection();
		try {
			if (!this.#closed) await this.#join();
		} catch (error: unknown) {
			this.options.logger.error("voice.reconnect.failed", { error });
			this.#close();
		} finally {
			this.#reconnecting = false;
		}
	}

	async #onDisconnected(connection: VoiceConnection): Promise<void> {
		if (this.#closed || this.#reconnecting || connection !== this.#connection) return;
		try {
			// 別のVCへ移されたなど、Discord側で張り直している途中なら戻るのを待つ。
			await Promise.race([
				entersState(connection, VoiceConnectionStatus.Signalling, RECONNECT_GRACE_MS),
				entersState(connection, VoiceConnectionStatus.Connecting, RECONNECT_GRACE_MS),
			]);
		} catch {
			this.options.logger.warn("voice.connection.lost", { channelId: this.channel.id });
			this.#close();
		}
	}

	#close(): void {
		if (this.#closed) return;
		this.disconnect();
		this.handlers.onClosed();
	}

	#destroyConnection(): void {
		const connection = this.#connection;
		this.#connection = undefined;
		this.#receiving.clear();
		if (connection !== undefined && connection.state.status !== VoiceConnectionStatus.Destroyed) {
			connection.destroy();
		}
	}

	// 再生の途中で音量を変えられるよう、Opus化は再生に合わせて1フレームずつ行う。
	#frames(pcm: Buffer): Readable {
		let offset = 0;
		const stream: Readable = new Readable({
			objectMode: true,
			highWaterMark: PLAYBACK_BUFFERED_FRAMES,
			read: () => {
				if (offset >= pcm.length) {
					stream.push(null);
					return;
				}
				const frame = Buffer.alloc(FRAME_BYTES);
				pcm.copy(frame, 0, offset, Math.min(offset + FRAME_BYTES, pcm.length));
				offset += FRAME_BYTES;
				scaleVolume(frame, this.#volume);
				stream.push(this.#encoder.encode(frame, FRAME_SAMPLES));
			},
		});
		return stream;
	}
}

function scaleVolume(frame: Buffer, volume: number): void {
	if (volume === 1) return;
	for (let offset = 0; offset < frame.length; offset += 2) {
		frame.writeInt16LE(Math.round(frame.readInt16LE(offset) * volume), offset);
	}
}
