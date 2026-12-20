/**
 * IM channel workspace — re-exports the channel sandbox seed (`ws_im`).
 * Prefer {@link isChannelWorkspaceId} / {@link CHANNEL_SEED_SPECS} for new code.
 */

export {
  IM_AGENT_PRESET_ID,
  IM_WORKSPACE_ID,
  IM_WORKSPACE_TITLE,
  isImWorkspaceId,
  isChannelWorkspaceId,
  isBuiltInChannelId,
} from "./channel-workspace.js";
