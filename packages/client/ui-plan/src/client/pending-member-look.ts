/**
 * Look used while Face `companionBall` has not landed yet.
 * Must never fall through to Host `ui-presence` (老板装扮), or the composer-floor /
 * Overview 被委派方 seat flashes Boss on every session switch.
 */
export const PENDING_MEMBER_LOOK = Object.freeze({
  shape: 'blob',
  color: 'cream',
  kitHat: 'none',
  kitGlasses: 'none',
  kitHeld: 'none',
  overlayHat: '',
  overlayGlasses: '',
  overlayHeld: '',
})
