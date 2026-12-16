# Local speech input

## Dictate a chat message locally

Select **Record voice for this message** in the composer. Phaethon ships the local speech engine and automatically downloads and verifies the 32.2 MB model the first time you record. Later recordings work offline. Phaethon transcribes short segments as you speak, with no recording timer. **Stop recording** inserts the text in your original draft. Leaving that chat also stops capture. **Cancel** discards the dictation. Review and edit the inserted text before sending it. Change automatic language detection or remove the cached download under **Settings → General → Voice input**. [Whisper model and SHA-256](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-tiny-q5_1.bin).

Linux uses the stable CPU binding because newer prerelease binaries failed on an x64 CPU during verification. It uses the system OpenMP runtime (`libgomp.so.1`). The Debian package declares it as a dependency. AppImage and source builds use the copy installed by the Linux distribution.

You can also focus the message box and use `Win+H` for Windows voice typing. The NSIS installer has no MSIX package identity, which the Windows Runtime speech recognition API requires. On macOS, system dictation remains available through its configured shortcut. [Windows speech recognition requirements](https://learn.microsoft.com/en-us/windows/apps/develop/input/speech-recognition).

## Record lectures and meetings

Open **Record** in a space, choose a folder, enter a title and date, and start recording. Pause when needed. Stop and save waits for the last audio samples. Phaethon saves notes and a dated Markdown transcript in the selected folder’s Transcripts directory. The audio stays in memory on this device. Interrupted sessions keep their last checkpoint and are marked incomplete. If the speech engine falls ten sections behind, recording stops with a warning.

## Find a transcript

Select **Transcripts** to search by title, folder or date. Click a result to open the saved file, or choose **Ask** to prepare a draft. While recording, use **Add timestamp** to mark a note. Select the running timer to return from the library without interrupting capture.
