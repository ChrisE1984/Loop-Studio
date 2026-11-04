# Looproom

A browser-based multitrack looping MVP. Audio tracks capture sound from a microphone or audio interface; MIDI tracks record controller notes and can play simple built-in keys, bass, drum, and pad sounds.

## Run locally

From this folder, start a local web server:

```powershell
py -m http.server 8000
```

Open <http://localhost:8000> in a modern browser. Microphone capture requires `localhost` or HTTPS and permission from the browser. MIDI input requires a connected controller and a browser that supports Web MIDI (currently best supported in Chrome and Edge).

## Connect an instrument

For guitar or bass, connect the instrument to the instrument/Hi-Z input on a USB audio interface, then connect the interface to your computer or mobile device. In Looproom, choose **Audio input**, select **Find devices**, allow microphone permission, and pick the interface. New audio recordings will use that selected input directly. Keyboards can use a line input on the interface; microphones use its appropriate mic input.

A USB-AUX adapter works only if it is a USB audio input device that your browser and operating system recognize. A passive cable that merely adapts a connector cannot convert the analog instrument signal to digital audio or provide a proper Hi-Z input. The app can select an input device, but it cannot make an incompatible cable act as an audio interface.

## Make a loop

1. Set the tempo and loop length before the first recording.
2. Add an audio or MIDI track.
3. Press the red record button. Recording begins on the next bar and stops after one loop.
4. For MIDI, connect a controller and choose an instrument on the track.
5. Play or restart tracks individually, or use the session transport to play/stop all.
6. Export the mix as a WAV file.

Tempo and loop length lock after a recording so captured loops remain synchronized. Delete all recorded tracks to set a new tempo or loop length.

## Current scope

- Responsive browser UI that works across desktop and mobile browsers.
- Synchronized audio loops and per-track play, stop, restart, mute, and volume.
- MIDI note capture with lightweight synthesized bass, drums, keys, and pad sounds.
- WAV export of the current loop.
- Sessions are held in memory in the current tab; export the mix before closing or reloading it.

This is a starter MVP, not a production audio workstation. It does not yet save editable sessions, time-stretch audio, support MIDI output devices, or convert recorded audio (such as a bass recording) into drum or other instrument sounds. Use MIDI tracks for assigning a controller performance to different built-in instruments.
