# Chrome speech in ChurchKit

ChurchKit 0.5.0 can use **Google Chrome's online speech recognition** from VerseCue on Windows. Chrome runs a small microphone helper in its own ChurchKit profile. VerseCue receives the resulting text and continues to handle transcript history, Bible matching, English/Romanian language switching and projection.

## First recording

1. Install or update **Google Chrome 135 or later** on this PC. Standard Google Chrome installations are detected when needed. If Chrome is installed elsewhere, use **Choose Chrome** in VerseCue to select its `chrome.exe`.
2. Open VerseCue's speech settings and select **Google Chrome · online**. Choose English, Romanian or Auto.
3. Press **Record**. ChurchKit opens the Chrome speech helper.
4. In the helper, press **Start microphone** and allow Chrome's microphone request. This permission belongs to the dedicated ChurchKit Chrome profile, even if you already gave a normal Chrome profile permission elsewhere.
5. Choose the required microphone in the helper. If a session is already recording, stop before changing the microphone and then press Record again.
6. Once the helper shows **Listening**, minimise it. Use VerseCue's Record/Stop controls in ChurchKit for subsequent recording. Use **Open Chrome window** to return to microphone setup or view a problem.

Chrome sends microphone audio to Google's online speech service. Internet access is required. ChurchKit does not require a Google API key or download a local model for this provider. Select Parakeet if you prefer local speech processing after downloading its model.

The helper remains idle between recordings. Opening setup alone does not start a microphone. Closing ChurchKit stops its helper; it does not close your other Chrome windows. ChurchKit starts with no recording in progress after reopening.

## Why a minimised helper?

The first use needs a visible microphone permission prompt. This release uses Chrome's ordinary permission flow and supports minimising the helper after it is listening. It does not use permission-bypassing command flags or claim unattended headless microphone support.

Chrome added the `SpeechRecognition.start(audioTrack)` input used here in version 135. Keeping the selected microphone track open lets the helper reuse that microphone when Chrome's recognition session restarts. Chrome permits active microphone capture in a background or minimised page; a one-time permission can still expire or be revoked.

Primary references:

- [Chrome 135: MediaStreamTrack support for Web Speech](https://developer.chrome.com/release-notes/135#add_mediastreamtrack_support_to_the_web_speech_api)
- [Chrome microphone permissions and background capture](https://developer.chrome.com/blog/one-time-permissions#expiration_of_one-time_permissions)
- [Chrome Headless documentation](https://developer.chrome.com/docs/automation-and-testing/headless)

## If recording does not start

| Message or symptom | What to do |
| --- | --- |
| Chrome is not found | Install Google Chrome, or use Choose Chrome to select its executable. Edge and unbranded Chromium are not substitutes for this provider. |
| Chrome is too old | Update Google Chrome to version 135 or later, close the helper and try again. |
| Waiting for microphone | Open the helper and complete its Start microphone action and Chrome permission prompt. |
| Microphone denied | Allow microphone access in Windows privacy settings and Chrome's site permissions for the local ChurchKit address, then try again. |
| Wrong microphone | Stop recording, change the microphone in the helper and start again. Its device list is separate from VerseCue's Parakeet microphone list. |
| Network or speech-service error | Check the internet connection. Short interruptions receive bounded retries; a persistent error stops recording. Try again or use Parakeet. |
| Helper closed or disconnected | Reopen it from VerseCue and start a fresh recording. A disconnected session does not silently resume microphone capture. |
| Chrome selected but no live text | Confirm that the helper says Listening and that the microphone is active. Check the chosen language. The external speech service can still fail even when Chrome and the microphone are working. |

Stopping waits for Chrome's final phrase. If Chrome fails to finalise before its timeout, a last interim phrase may be retained with an explicit fallback indication. A lost transcript connection stops the session, rather than continuing a recording with no receiving operator. Microphone recording also prevents update installation; stop first and let the transcript finish saving.

## Data and verification

The helper profile and saved Chrome path live inside `%APPDATA%\ChurchKit`, in `ChromeSpeech` and `chrome-speech-launcher.json`. Transcript history remains in VerseCue's existing local data. Helper authentication is a per-launch random capability; it is not placed in public audience output or update settings. The normal personal Chrome profile is not used.

Automated tests cover the launcher, permission/start lifecycle, ordered transcript transport, replay and duplicate handling, disconnection, final-phrase delivery and shutdown. Development browser tests use simulated recognition events for repeatability. The development environment does not have a real Windows microphone and branded Google Chrome cloud session, so successful live recognition must be checked on your PC before use in a service.

## Additional speech languages in 0.6.0

In VerseCue Settings, choose a language/dialect from the Chrome speech list, or choose **Add another language…** and enter a valid BCP 47 locale such as `fr-CA`. The list contains 103 published Google-demo/documented choices; support for a requested locale depends on Chrome's service. Unsupported-language errors name the selected locale and stop the microphone.

Speech works without an installed Bible in that language. Install your own matching translation separately in **Library → Bibles** if you want scripture matching. English KJV remains included; Romanian text is now user-installed. The **Auto · EN / RO** option still switches only English/Romanian, and local Parakeet models retain their own supported language sets.
