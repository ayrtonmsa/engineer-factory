# Windows and macOS preview

The 0.2.0 alpha keeps one engine per Linux guest. The host runs an MCP stdio client. The guest owns the repositories, provider CLIs, login sessions, checks, approvals and private state. Host logins do not establish guest login. An existing Ubuntu installation on another machine remains separate.

Use only a disposable Ubuntu 24.04 desktop guest matching the package architecture and synthetic repositories. Keep them on its Linux filesystem. The Windows wizard can request WSL setup separately. The Mac assistant stages the guest package and offers Codex and Claude Code registration. Provision the VM separately. Other host clients still use manual registration. The native ARM64 build path requires a matching Linux ARM64 runtime and dependencies. Validation on ARM64, Apple Silicon and Windows on ARM is pending. Windows preview packages accept only amd64 guests.

## Prepare the guest

Use a regular Linux account with a graphical session, a user systemd manager and permission to install packages. Use a trusted matching checkout for the scripts and verify the expected SHA-256 independently. Preview checks a private copy and simulates APT dependency resolution. Installation copies and verifies again, requests sudo in the guest and may download dependencies. Each run removes its temporary copy.

For an upgrade, finish activities, disable policies, close clients, back up private state and stop the previous guest service first. The helper checks the current user's units and rejects an equal or older installed package. Use a single-user guest. Do not point this preview at a live installation.

### Windows wizard

This unsigned local alpha targets x64 Windows and a distribution named exactly `Ubuntu-24.04`. The wizard embeds the validated Linux package and helper. Guest installation requires no Windows Node installation. The optional host client helper requires Node 24.12 or later in the 24 series. Its GUI, elevation, guest login, console prompts and host launch still require a Windows test. Use a disposable machine and keep Windows protections enabled.

1. Check the executable against the trusted build SHA-256. Open `EngineerFactory-0.2.0-alpha.5-Windows-x64.exe` as a regular user. Select Portuguese or English.
2. Only on a machine missing WSL or Ubuntu, choose **Set up WSL and Ubuntu-24.04**. Confirm the separate Microsoft installation if desired. This starts [WSL installation](https://learn.microsoft.com/en-us/windows/wsl/install) with administrator permission and closes the wizard. Restart if requested, open Ubuntu, create the Linux account and reopen the wizard. If Windows cannot start WSL, complete the Microsoft setup first.
3. Choose **Preview**. The Windows temporary directory must be accessible in WSL. Review the dependency list and check the guest version. A failed preview blocks installation. Continue to confirm or decline. Silent installation is disabled.
4. Enter the Linux password only at the guest sudo prompt. Review any APT prompts. An interrupted install may leave partial package state. Inspect Ubuntu before retrying.
5. After the package check, choose whether to launch Factory. Use **Connect assistant → Windows** inside the guest, then follow **Verify and revoke** below. If the window does not appear, open Engineer Factory from Ubuntu and check WSLg. The wizard does not remove WSL or existing distributions.

For a distribution with a different name, use the manual path below.

### Windows from source

1. In PowerShell, run `wsl -l -v`. Use an existing Ubuntu 24.04 distribution listed as version 2, with WSLg and user systemd. See [WSL commands](https://learn.microsoft.com/en-us/windows/wsl/basic-commands) and [Linux GUI apps](https://learn.microsoft.com/en-us/windows/wsl/tutorials/gui-apps).
2. On Windows, use Node 24.12 or newer within major 24. Keep both scripts together on a drive accessible from WSL. Replace the example values. Review the preview before running the second command.

```powershell
$deb = 'C:\Downloads\engineer-factory_0.2.0-alpha.5_amd64.deb'
$sha = '<trusted SHA-256>'
node .\scripts\install-wsl.mjs Ubuntu-24.04 $deb $sha
node .\scripts\install-wsl.mjs Ubuntu-24.04 $deb $sha --install
```

3. Open Engineer Factory in the guest desktop or run `/opt/engineer-factory/bin/launch` there. Choose **Connect assistant → Windows**. Confirm the exact distribution and Linux user. The Windows MCP command invokes the dedicated launcher through `wsl.exe`. Use a trusted host account and client with a trusted executable search path.

### macOS assistant

The unsigned ZIP contains an experimental Finder app. Use it only on a disposable test machine with a preconfigured Ubuntu Desktop 24.04 VM matching the bundled guest architecture. Check the ZIP digest before opening it. If macOS blocks the app, stop and record the message. Do not disable Gatekeeper.

1. Open **Engineer Factory.app** and choose **Transfer package**. Select a folder shared with the guest and confirm the destination. The assistant copies the bundled package and helper into a new directory and verifies both copies. An interrupted transfer can leave a partial directory. Use only a completed transfer with an `INSTALL.txt` file.
2. In the guest, open that folder and follow `INSTALL.txt` to preview and install. The guest terminal and Linux authentication are still required. For upgrades, finish work and follow the backup steps above.
3. Follow steps 2 and 3 of **Manual macOS setup** below. Choose **Save JSON** and select a private folder available on the Mac.
4. Reopen the assistant and select **Connect assistant**, choose a client and select the saved JSON file. See **Host clients** below for requirements.

### Manual macOS setup

1. Copy the guest script and package into the Linux VM. From its desktop terminal, set `deb` to the package path and `sha` to its trusted SHA-256. Review the first command's output before installing.

```sh
bash scripts/install-guest.sh "$deb" "$sha"
bash scripts/install-guest.sh "$deb" "$sha" --install
```

2. Configure the VM's NAT to forward only a Mac loopback port such as `127.0.0.1:2222` to the guest SSH service. Verify the guest host key fingerprint from the VM console before trusting it on the Mac. Keep host key checking enabled.
3. From the VM desktop open Engineer Factory and choose **Connect assistant → macOS**. Enter the forwarded port. The [SSH client](https://man.openbsd.org/ssh.1) uses batch mode, no TTY, no agent forwarding and no SSH config file. Set up a dedicated key available through the Mac SSH agent. Restrict its guest authorized key with `restrict,command="/exact/generated/launcher"` using the last argument shown by the dialog. Keep the guest desktop session open. A shell startup message on stdout can break MCP.

## Host clients

Create a separate guest connection for each client. Choose **Save JSON** in the guest and approve a private folder shared with the host. The guest refuses to overwrite an existing file. Keep the file out of source control. Reopen the Windows wizard and click the client button, or choose **Connect assistant** on the Mac. Select the JSON file. These controls require Node 24.12 or later in the 24 series. On Windows the wizard looks for Node in the standard 64-bit Program Files folder. The Mac assistant searches system, Homebrew and local binary directories.

Use trusted native executables on PATH. The Windows helper requires `codex.exe` or `claude.exe` for automatic registration. Use manual setup for shell shims. For the command line, extract the host tools ZIP and choose only the matching command.

```sh
node scripts/connect-host.mjs factory-connection.json codex
node scripts/connect-host.mjs factory-connection.json claude
node scripts/connect-host.mjs factory-connection.json openbot
```

The utility accepts one packaged guest entry under `/home/<user>/.local/share/engineer-factory/desktop`. It reconstructs the expected arguments and uses the absolute Windows system path to WSL. Check the displayed executable, account and destination before confirming. Avoid concurrent profile edits.

- **Codex** checks and adds a missing global entry, then checks the saved configuration. It refuses conflicting or disabled entries.
- **Claude Code** requests a user-scoped registration with `mcp add-json`. An existing name blocks registration. The helper avoids health checks that could start servers. Verify access separately.
- **OpenBot** displays the server name, command and individual arguments for manual entry. It never writes to the OpenBot profile.

## Updates and recovery in Ubuntu

Alpha.3 adds **Updates and backup** to the installed desktop shortcut. Right-click it in Ubuntu. On desktops without shortcut actions, run `/opt/engineer-factory/bin/launch --updates`. The menu works with the engine stopped.

1. Finish activities, disable policies and close all clients. Choose **Stop idle service for maintenance** if the service is running. Confirm only after closing clients. The action checks for work twice. Reopen the maintenance menu after the service stops.
2. Choose **Check local package** and enter an independently trusted SHA-256, or **Check stable release on GitHub**. The latter contacts the public [latest release endpoint](https://docs.github.com/en/rest/releases/releases#get-the-latest-release) without account credentials. It accepts a newer stable version only, with a single matching guest package and a SHA-256 digest from GitHub. The digest checks integrity against release metadata. It does not establish a separate publisher signature.
3. Review the version and release notes. Confirm before downloading. Choose a writable private folder on the Linux filesystem with enough space for the download, two staging copies and a full backup. An interrupted verification never hands the package to the installer.
4. Confirm the simulated APT plan and the private backup. The updater rechecks the staged package, installed version and simulated plan. The system file handler opens the verified copy for a separate decision. Check the actual package version and dependencies there. Opening a file does not prove installation. Retain the backup until projects, history, skills, routing and client access have been checked. Remove redundant downloads and staging copies manually after validation.

The daily check is **off by default**. Enable or disable it in the same menu. At launcher startup it checks at most once per 24 hours, displays an available version and never downloads, stops the service or installs in the background. Failed checks can be retried manually. The check setting lives outside the engine state under `~/.config/engineer-factory`.

### Backup and restore

Choose **Create local backup** before maintenance or use the backup prompt during an update. A stopped service and private desktop data directory are required. Copies live in private sibling folders named `factory-copy-*`. They can contain credentials, projects, history, skills, worktrees and large recovery files. Keep them private and outside Git. The backup skips the session token and running process lock. It preserves symlink targets as links. External repositories, external skills, provider logins outside this directory and host client profiles require separate backups.

If the upgrade fails, close clients, stop the engine, choose **Restore local backup**, select the original trusted backup folder and compare its digest with your receipt. The Linux utility verifies the copy, requires confirmation and atomically exchanges the desktop tree with a verified duplicate. The previous state is retained separately. A changed client grant, Jira policy, workspace or worktree recovery tree blocks automatic replacement. Never import a backup from another person. The receipt is an integrity check, not an independent signature.

Recovery restores local data only. It cannot reinstall a prior binary, undo remote actions or safely replay work submitted after the backup. Reconcile any external actions and check provider access before resuming. If the data root is missing, lacks its marker or has an unsupported filesystem, stop and recover manually from a preserved copy.

## Verify and revoke

- If you did not register automatically, add the displayed server entry to the host client. Preserve existing servers. For a form, copy the command and each argument separately. Never copy session files or provider credentials.
- Ask for `factory_onboard`. A fresh connection should see no projects. Authorize one synthetic project through the guest dialog and check that only that project appears. The Linux probe cannot establish host connectivity.
- Revoke that connection in the guest and repeat the request in the open client. Expect denial. Remove the host entry and any dedicated SSH key separately. Revoking an MCP grant does not revoke OS access.
- If the host cannot connect, check guest uptime, the distribution or port, host key and user, graphical session and service version. Use **Test and repair** for the same target. Revoke and create a new connection to change the target. Never bypass isolation or confirmations.

## Acceptance still required

Test cold install, upgrade with preserved grants and routing, restart, actual host MCP handshake, visible Linux confirmation and cancellation, revocation and isolation checks on each host. Record host and guest versions and client versions. Test provider login separately with explicit authorization. The automated suite exercises guest stdio and simulates the host boundary.


## Building the Windows preview on Linux

Use Node 24, dpkg, NSIS 3.10 with Unicode plugins, 7-Zip with NSIS extraction, Python 3 with Pillow, PyGObject and the Rsvg 2.0 bindings. Use the matching trusted guest alpha digest. Choose an unused output path. The build extracts the result and compares both payload files before writing the final executable.

```sh
bash packaging/windows/test.sh
bash packaging/windows/build.sh "$deb" "$sha" dist/windows/EngineerFactory-0.2.0-alpha.5-Windows-x64.exe
```

The cross-build test produces a synthetic package twice, compares the outputs and checks rejection of an invalid checksum, wrong package name, architecture, version and existing destination. Test the executable separately on Windows, including declined elevation, cancelled installation, a cold WSL setup, an existing distribution and upgrade. Confirm that no provider starts automatically and that grants survive a guest restart.

## Building the Mac assistant

Use the same Linux guest package and the Python image dependencies listed above. The Linux build verifies the guest digest, Debian metadata and alpha version before packaging. Preserve the original ZIP and use its independently verified digest when creating the disk image on a Mac.

```sh
# Linux
python3 packaging/macos/build.py "$deb" "$sha" dist/macos/EngineerFactory.zip
# macOS
bash packaging/macos/dmg.sh dist/macos/EngineerFactory.zip "$zip_sha" dist/macos/EngineerFactory.dmg
```

The disk image script uses native macOS tools and verifies the image. Code signing and notarization remain separate release steps. The Linux cross-build cannot validate Finder, AppleScript dialogs, macOS security policy, a real shared folder or SSH access.
