import type { VoiceChannelRef } from "../domain/voice-event";
import type { VoicePcm } from "./speech-port";

export type SpeechSegment = Readonly<{
	text: string;
	durationMs: number;
	sttMs: number;
	behindMs: number;
}>;

export type VoiceLinkHandlers = Readonly<{
	onSegment(userId: string, segment: SpeechSegment): void;
	onSpeechStarted(userId: string): void;
	onSpeechProgress(userId: string, text: string): void;
	onHumanCount(count: number): void;
	onClosed(): void;
}>;

export interface VoiceLink {
	readonly humanCount: number;
	play(audio: VoicePcm): Promise<boolean>;
	stop(): void;
	setVolume(volume: number): void;
	setMuted(muted: boolean): void;
	disconnect(): void;
}

export interface VoiceGatewayPort {
	resolveChannel(channelId: string): Promise<VoiceChannelRef>;
	findUserChannel(userId: string): Promise<VoiceChannelRef>;
	connect(
		channel: VoiceChannelRef,
		handlers: VoiceLinkHandlers,
		options: Readonly<{ muted: boolean }>,
	): Promise<VoiceLink>;
	speakerName(channel: VoiceChannelRef, userId: string): Promise<string>;
}
