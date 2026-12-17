# Is Another Session Busy?

Read this before giving more work to another Session. The `oysterun-sessions`
and `oysterun-session-chat` modules both use it.

1. Read the target's status once:

   ```bash
   "$OYSTERUN_CLI_BIN" sessions status --session-ref "<name>" --json
   ```

2. Look at `result.provider_lifecycle`:
   - `active: true`, or `state` is `queued`, `dispatching`, `running` or
     `pending_control`: the agent is busy. Do not send another prompt.
   - `active: false` with no `active_message_id`: it is idle. Read its latest
     reply with `chat recent --session-ref "<name>" --limit 10 --json`, then
     send at most one new, non-duplicate message.
   - The field is missing, the read fails, or the name matches more than one
     Session: you do not know. Say so and do not send unless the user asks.
3. `alive` and `ready` only say the Session is running, not that its agent is
   working. An `Agent is typing` indicator that is on means busy; when it is
   off, that alone does not prove idle.
4. Do not poll, wait in a loop, or ask the other agent whether it is busy.
   After `chat send`, the reply comes back to you automatically (see
   `oysterun-session-chat`).
