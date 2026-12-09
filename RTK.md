# Shell commands

Use `rtk` for interactive shell commands when it is available. Use `rtk proxy` when raw command behavior is required. Programmatic child-process APIs inside this application invoke explicit executables with argument arrays and never interpolate shell strings.
