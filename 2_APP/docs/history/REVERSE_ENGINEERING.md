# Public-Screen Reverse-Engineering Notes

> 2026-10-16~17 시점의 관찰 기록입니다. 본문의 파일 이름(`backend.mjs` 등)과 테스트 수는 그때 기준이며,
> 현재 구조는 [../README.md](../../README.md)를 보세요.

## Scope

- Target URL: `https://web.telegram.org/k/`
- State inspected: public logged-out entry screen, no account session
- Observation date: 2026-10-16
- Evidence used: shared browser accessibility snapshot and visible-page screenshot
- Source review: REA browser-observation implementation and documentation in
  the neighboring `rea-main` project

No account, phone number, QR scan, passkey ceremony, private conversation,
authenticated request, or user data was accessed. This is a bounded observation
of the public entry state, not a claim of full Telegram Web reverse engineering.

## Direct Observations

The browser page title is `Telegram Web`. Its initial visible panel is headed
`Log in by QR Code` and asks the user to scan with the Telegram phone app. The
screen presents three steps:

1. Open Telegram on the phone.
2. Open Settings, Devices, then Add Device.
3. Point the phone at the screen to confirm login.

The same public screen exposes controls labelled `Log in by phone number`,
`한국어로 계속`, `Log in by passkey`, and `Dark Mode`. The screenshot shows a
QR-shaped graphic beside the instructions. The chat inbox is not visible before
authentication. The phone-number control remained on the same screen during the
available browser interaction attempt, so its destination and behavior are not
verified here.

## Product Inferences

These are design interpretations, not additional observations:

- QR is presented as the preferred/default entry method, with phone and passkey
  alternatives on the same screen.
- The numbered copy makes the phone-app handoff part of the QR sign-in flow.
- Language and appearance are entry-screen preferences, separate from account
  authentication.
- The logged-in chat layout, message protocol, persistence, encryption, and
  synchronization cannot be inferred from this public page.

## REA Analysis Path Reviewed

The source project documents a passive browser-observation route through
`list_browser_targets`, `inspect_web_page`, `analyze_web_bundle`,
`observe_web_session`, and `capture_web_screenshot`. Relevant source surfaces are
`src/application/BrowserObservationService.ts` and
`src/browser/CdpBrowserProvider.ts`; the operating guidance is in
`docs/browser-observation.md` and `docs/browser-scenario-contract.md`.

REA's passive CDP provider attaches to an explicitly selected browser target; it
does not drive page actions or evaluate target code. Scenario capture is a
separate Playwright route that can drive declared actions and capture DOM,
accessibility, and screenshots. The current review used the shared browser's
visible page; no local CDP endpoint or REA-produced Evidence bundle was supplied
for this pass. This distinction matters: the notes above are direct page
observations, not a persisted REA Evidence record.

## Independent Build Decisions

The first pass (2026-10-16) shipped QR, phone-number and passkey preview panels
modelled on the observed entry screen. Those previews were later replaced by a
real Gpass account flow, so they no longer exist in the code:

- Email/password registration and login backed by `backend.mjs` and SQLite.
  The QR, phone and passkey methods were not reimplemented: the observation
  did not establish their protocols, and no Telegram payload or flow is copied.
- Conversations, membership, messages and read cursors are server-owned
  records. The client keeps only loaded message pages and tab-local pin/mute
  state, and it preserves both when it refreshes conversation metadata.
- Read receipts come from other members' server read cursors (`peerReadAt`).
  The UI shows ✓ for sent and ✓✓ only when a cursor has reached the message.
  Earlier builds always showed ✓✓, which displayed an inference as an observation.
- Unsupported surfaces (media, calls, password reset mail) are labelled as
  unsupported instead of showing sample counts.
- Lifecycle: logout disconnects the sockets authenticated by that session, and
  expired sessions and rate-limit windows are swept periodically.
- Socket.IO handshakes and API requests reject a foreign `Origin`.

## Verification (2026-10-17)

- `npm run check` passed.
- `npm run test:backend` passed 2/2. The tests cover registration, sessions,
  membership isolation, message broadcast, the peer read cursor and the
  `conversation:read` event, logout socket disconnect, and cross-origin API and
  handshake rejection.
- Browser check against a local server with a temporary database: thread content
  survives open/read/refresh, sent messages show ✓ and then ✓✓ after the peer
  reads, a peer message arrives in real time, and the server unread count stays 0
  while the conversation is open. Not browser-verified in this pass: the detail
  panel, contacts view and mobile layout after these changes.

## Not Established

The observation does not establish QR payload format, server endpoints,
authentication/session storage, chat list behavior, message schemas, media
transfer, cryptography, multi-device synchronization, or any behavior after
successful Telegram authentication. Gpass does not claim functional parity with
those unavailable surfaces.