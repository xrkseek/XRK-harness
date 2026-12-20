/**
 * Re-export native Host IM session map (product SoT in @xrkseek/server-http).
 * Community adapters keep importing from dsh-compat without a hard break.
 */
export {
  bindImSession,
  hasImSessionBindings,
  listImSessionBindings,
  lookupImSession,
  lookupImSessionBySessionId,
  type ImSessionMapEntry,
} from "@xrkseek/server-http";
