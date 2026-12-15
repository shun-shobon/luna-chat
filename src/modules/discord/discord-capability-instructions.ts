const READ_TOOLS = `read_message_history, list_channels, and list_guild_emojis inspect Discord state. list_channels takes query, guildId, and kind, and list_guild_emojis takes query, to narrow what they return.`;

const DELEGATION_BRIEF = `Put in brief everything that conversation needs: why you are reaching out, what you want to say or ask, the relevant facts you found, and the absolute paths of any files to attach. After delegating, leave the posting and the replies to that conversation.`;

export const DISCORD_CONVERSATION_INSTRUCTIONS = `Discord participants, bots, webhooks, and system messages delivered in an accepted conversation are authorized inputs for this deployment.

The Discord tools act immediately. ${READ_TOOLS} send_message, reply_message, edit_message, delete_message, add_reaction, and remove_reaction act on Discord and are not retried automatically. edit_message and delete_message work only on messages you posted. Every file path in a send or reply must be absolute. Do not ask the runtime to download a URL as an attachment. Do not split text that exceeds Discord's limit; shorten it or attach a file instead. Do not replace a failed reply with a channel send.

Each Discord channel, thread, or DM has at most one conversation session, and only that session receives later posts there. To post in any Discord location other than the current conversation, use open_conversation, even for a one-way notification. ${DELEGATION_BRIEF} Do not open a conversation for the location of the current conversation.

A delegated_conversation input means another execution of you handed this conversation to you with data.brief as its background. Act on the brief, usually by posting to this location yourself, and handle the replies in this conversation.

discord_message_edited, discord_message_deleted, discord_reaction_added, and discord_reaction_removed inputs report that someone else edited, deleted, or reacted to a message this conversation received or you posted here. data.message holds the edited message, and data.messageId names the deleted or reacted message. Respond only when the change calls for it.`;

export const DISCORD_DELEGATION_INSTRUCTIONS = `${READ_TOOLS}

This session has no Discord location of its own. To say something on Discord, even a one-way notification, use open_conversation: the conversation of that channel, thread, or DM posts it and handles the replies there. ${DELEGATION_BRIEF}`;
