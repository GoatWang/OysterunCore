# P042 Recording Composer Reference

`recording-composer-reference-full.png` is the Owner-supplied full iPhone
reference. Keep the complete screenshot unchanged. Automated comparison crops
only the recording composer at `x=17, y=704, width=554, height=68`; it does not
compare unrelated private screen content.

Capture the real Route C composer element in light mode while the development
fixture query is active:

```text
?oysterun_voice_input_fixture=recording
```

Use the separate local-only fixture below to verify that Stop/Send returns to
the normal, disabled composer while transcription is pending:

```text
?oysterun_voice_input_fixture=transcribing
```

Then run:

```bash
npm --prefix dev/client/web-chat run verify:p042:recording-visual -- \
  --actual /absolute/path/to/composer-element.png \
  --diff /tmp/p042-recording-composer-diff.png
```
