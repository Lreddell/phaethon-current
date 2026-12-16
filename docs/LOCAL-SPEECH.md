# Local speech input

## Dictate a chat message locally

Select **Record voice for this message** in the composer. Phaethon ships the local speech engine and automatically downloads and verifies the model the first time you record. Later recordings work offline. Phaethon transcribes short segments as you speak, with no recording timer. **Stop recording** inserts the text in your original draft. Leaving that chat also stops capture. **Cancel** discards the dictation. Review and edit the inserted text before sending it. Change automatic language detection or remove the cached download under **Settings › General › Voice input**.

The speech engine is the stable `@fugood/node-whisper` 1.1.3 build on every platform. On Linux it uses the system OpenMP runtime (`libgomp.so.1`). The Debian package declares it as a dependency. AppImage and source builds use the copy installed by the Linux distribution.

You can also focus the message box and use `Win+H` for Windows voice typing. The NSIS installer has no MSIX package identity, which the Windows Runtime speech recognition API requires. On macOS, system dictation remains available through its configured shortcut. [Windows speech recognition requirements](https://learn.microsoft.com/en-us/windows/apps/develop/input/speech-recognition).

### Models

Choose the model under **Settings › General › Voice input › Speech model**. Each is pinned to a whisper.cpp commit on Hugging Face and checked by size and SHA-256 before use (`src/server/voice/model.ts`).

| Choice | Model | Download |
|---|---|---|
| Fast | [Whisper Tiny multilingual, q5_1](https://huggingface.co/ggerganov/whisper.cpp/blob/f281eb45af861ab5e5297d23694b7d46e090c02c/ggml-tiny-q5_1.bin) | 31 MB |
| Standard (default) | [Whisper Small multilingual, q5_1](https://huggingface.co/ggerganov/whisper.cpp/blob/f281eb45af861ab5e5297d23694b7d46e090c02c/ggml-small-q5_1.bin) | 181 MB |
| Best | [Whisper Large v3 Turbo, q5_0](https://huggingface.co/ggerganov/whisper.cpp/blob/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo-q5_0.bin) | 547 MB |

If live transcription falls behind during a lecture or meeting, try **Fast** before the next recording. It uses less processing time but can miss more words. It reuses the Tiny model from older installations.

The choice is saved as `model` in `<app data>/speech/settings.json`. A file without it means Standard. When another model is already installed, select **Download** to install the new choice. Phaethon keeps using the existing verified model until the new one is ready. It then removes the other models unless a recording is still using one. **Remove download** removes every model file.

### What Phaethon does with each segment

- **Context.** Whisper gets a short prompt (at most 600 characters, inside Whisper's 224-token limit): the space's name, the folder or course and the title of a recording, then the end of the text already transcribed in this session. When another spoken language than English or automatic detection is chosen, the names go in on their own, without English sentences around them. Whisper spells these names as shown and copies the prompt's punctuated style. Only names from the recording's own space are used, and the prompt never leaves the device. A segment that only repeats the prompt (Whisper does that on silence) is dropped.
- **Cleanup** (`src/server/voice/cleanup.ts`). Non-speech annotations such as `[BLANK_AUDIO]` or `(music)`, and a segment that is only "you", "Thank you." or "Thanks for watching", are dropped in every language. In English (chosen, or detected from the text when the language is automatic), "um", "uh", "er", "erm" and "hmm", false starts ("th- the") and immediate repeats ("I I think", "the the") are removed as well. Doubles people say on purpose ("that that", "had had", "no no", numbers) stay.
- **Speed.** On Apple silicon the engine uses the GPU (Metal) with flash attention. If Metal fails to start or fails a segment, Phaethon transcribes that segment again on the CPU and stays on the CPU until it restarts. Intel Macs, Windows and Linux use the CPU: the default 1.1.3 builds have no GPU backend there (Vulkan and CUDA are separate builds Phaethon does not ship). On an M5 Pro, Standard transcribed 17 seconds of speech in 0.27 s on Metal and 0.69 s on the CPU.

The engine reads these transcription options in 1.1.3: `language`, `translate`, `maxThreads`, `maxContext`, `maxLen`, `tokenTimestamps`, `tdrzEnable`, `wordThold`, `offset`, `duration`, `temperature`, `temperatureInc`, `beamSize`, `bestOf`, `prompt` (Whisper's initial prompt) and `nProcessors`. Phaethon sets `language`, `maxThreads` and `prompt`; the rest keep whisper.cpp's defaults, which already include temperature fallback (0.2 steps), blank suppression and a no-speech threshold of 0.6. `beamSize` has no effect because the binding always decodes greedily. Suppressing non-speech tokens and the no-speech threshold aren't exposed.

## Record lectures and meetings

Open **Record** in a space, choose a folder, enter a title and date, and start recording. Pause when needed. Stop and save waits for the last audio samples. Phaethon saves notes and a dated Markdown transcript in the selected folder’s Transcripts directory. The audio stays in memory on this device. Interrupted sessions keep their last checkpoint and are marked incomplete. If the speech engine falls ten sections behind, recording stops with a warning.

## Find a transcript

Select **Transcripts** to search by title, folder or date. Click a result to open the saved file, or choose **Ask** to prepare a draft. While recording, use **Add timestamp** to mark a note. Select the running timer to return from the library without interrupting capture.
