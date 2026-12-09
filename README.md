# opencode-shell-guard

Routes every shell command through `rtk` and stops repeated commands in OpenCode v2.

Two jobs on one hook, `ctx.shell.hook("create.before")`:

1. **rtk rewrite.** Each command goes through `rtk hook opencode "<cmd>"`. rtk answers
   `{}` when a rewrite would change what the permission rules decide, so a rewrite never
   widens what may run. Heredocs and multi-line scripts pass through unchanged.
2. **Loop breaker.** The 4th identical command in a row, in the same directory, within
   120 seconds, is replaced by a failing message the model reads:

   ```text
   shell-guard: same command ran 3 times in a row. Stop repeating it. Use one bounded
   wait loop (timeout 300 bash -c "until CHECK; do sleep 5; done"), change the command,
   or report the blocker to the user.
   ```

   A different command or a two-minute gap resets the count.

## Install

From npm:

```bash
opencode plugin add @vasilvestre/opencode-shell-guard
```

```jsonc
{
  "plugins": ["@vasilvestre/opencode-shell-guard"]
}
```

Or from a clone of the plugin:

```jsonc
{
  "plugins": ["./plugins/opencode-shell-guard"]
}
```

Needs `rtk` on `PATH`. Without it, the rewrite silently does nothing and the loop
breaker still works.

Requires OpenCode 2. The plugin has no dependency.
