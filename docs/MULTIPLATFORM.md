# Ubuntu updates and experimental Windows and macOS assistants

The [latest stable release](https://github.com/ayrtonmsa/engineer-factory/releases/latest) targets native Ubuntu Desktop installation and updates on amd64 and arm64 with Ubuntu 24.04 and newer, including 26.04. The shared helper requires `ID=ubuntu` and a two-digit release year of at least 24 followed by `.04` or `.10`. It checks the graphical session and user systemd manager separately. The optional AppArmor exception remains specific to Ubuntu 24.04. Verify each release package and its platform acceptance evidence separately.

The optional experimental host assistants keep one engine per Linux guest. The host runs an MCP stdio client. The guest owns the repositories, provider CLIs, login sessions, checks, approvals and private state. Host logins do not establish guest login. An existing Ubuntu installation on another machine remains separate.

For host assistant testing, use only a disposable Ubuntu 24.04 desktop guest matching the package architecture and synthetic repositories. Keep them on its Linux filesystem. The Windows wizard can request WSL setup separately. The Mac assistant stages the guest package and offers Codex and Claude Code registration. Provision the VM separately. Other host clients still use manual registration. The native ARM64 build path requires a matching Linux ARM64 runtime and dependencies. Validation on ARM64, Apple Silicon and Windows on ARM is pending. Windows preview packages accept only amd64 guests.

## Prepare the guest

Use a regular Linux account with a graphical session, a user systemd manager and permission to install packages. Use a trusted matching checkout for the scripts and verify the expected SHA-256 independently. Preview checks a private copy and simulates APT dependency resolution. Installation copies and verifies again, requests sudo in the guest and may download dependencies. Each run removes its temporary copy.

For an upgrade, finish activities, disable policies, close clients, stop the idle guest service and verify a private backup before installing. The helper checks the current user's units and rejects a proposed package whose version is equal to or older than the installed version. Use a single-user guest. Do not point this preview at a live installation.

### Windows wizard

The unsigned experimental wizard targets x64 Windows with WSL 2, WSLg, user systemd and an amd64 distribution named exactly `Ubuntu-24.04`. The wizard embeds the Linux package and helper. Guest installation requires no Windows Node installation. The optional host client helper requires Node 24.12 or later in the 24 series. Its GUI, elevation, guest login, console prompts and host launch still require a Windows test. Use a disposable machine and keep Windows protections enabled.

1. Check the executable against the trusted build SHA-256. Open `Factory.exe` as a regular user. Select Portuguese or English.
2. Only on a machine missing WSL or Ubuntu, choose **Set up WSL and Ubuntu-24.04**. Confirm the separate Microsoft installation if desired. This starts [WSL installation](https://learn.microsoft.com/en-us/windows/wsl/install) with administrator permission and closes the wizard. Restart if requested, open Ubuntu, create the Linux account and reopen the wizard. If Windows cannot start WSL, complete the Microsoft setup first.
3. Choose **Preview**. The Windows temporary directory must be accessible in WSL. Review the dependency list and check the guest version. A failed preview blocks installation. Continue to confirm or decline. Silent installation is disabled.
4. Enter the Linux password only at the guest sudo prompt. Review any APT prompts. An interrupted install may leave partial package state. Inspect Ubuntu before retrying.
5. After the package check, choose whether to launch Factory. Use **Connect assistant → Windows** inside the guest, then follow **Verify and revoke** below. If the window does not appear, open Engineer Factory from Ubuntu and check WSLg. The wizard does not remove WSL or existing distributions.

For a distribution with a different name, use the manual path below.

### Windows from source

1. In PowerShell, run `wsl -l -v`. Use an existing Ubuntu 24.04 distribution listed as version 2, with WSLg and user systemd. See [WSL commands](https://learn.microsoft.com/en-us/windows/wsl/basic-commands) and [Linux GUI apps](https://learn.microsoft.com/en-us/windows/wsl/tutorials/gui-apps).
2. On Windows, use Node 24.12 or newer within major 24. Keep both scripts together on a drive accessible from WSL. The example uses the 0.4.4 amd64 package. Use the verified package and its checksum from the same release, and the scripts from that verified release revision. Wait for the matching assets if you intend to install 0.4.4. Replace the example values and review the preview before running the second command.

```powershell
$deb = 'C:\Downloads\engineer-factory_0.4.4_amd64.deb'
$sha = '<trusted SHA-256>'
node .\scripts\install-wsl.mjs Ubuntu-24.04 $deb $sha
node .\scripts\install-wsl.mjs Ubuntu-24.04 $deb $sha --install
```

3. Open Engineer Factory in the guest desktop or run `/opt/engineer-factory/bin/launch` there. Choose **Connect assistant → Windows**. Confirm the exact distribution and Linux user. The Windows MCP command invokes the dedicated launcher through `wsl.exe`. Use a trusted host account and client with a trusted executable search path.

### macOS assistant

The unsigned `Factory.zip` contains an experimental Finder app. Use it only on a disposable test machine with a preconfigured Ubuntu Desktop 24.04 VM matching the bundled guest architecture. Check the ZIP digest before opening it. If macOS blocks the app, stop and record the message. Do not disable Gatekeeper.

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

The desktop shortcut has offered **Updates and backup** since 0.2.0-alpha.3. Right-click it in Ubuntu. On desktops without shortcut actions, run `/opt/engineer-factory/bin/launch --updates`. The menu works with the engine stopped.

1. Finish activities, disable policies and close all clients. Choose **Stop idle service for maintenance** if the service is running. Confirm only after closing clients. The action checks for work twice. Reopen the maintenance menu after the service stops.
2. Choose **Check local package** and enter an independently trusted SHA-256, or **Check stable release on GitHub**. The latter contacts the public [latest release endpoint](https://docs.github.com/en/rest/releases/releases#get-the-latest-release) without account credentials. It accepts a newer stable version only, with a single matching guest package and a SHA-256 digest from GitHub. The digest checks integrity against release metadata. It does not establish a separate publisher signature.
3. Review the version and release notes. Confirm before downloading. Choose a writable private folder on the Linux filesystem with enough space for the download, two staging copies and a full backup. An interrupted verification never hands the package to the installer.
4. Confirm the simulated APT plan and the private backup. The updater rechecks the staged package, installed version and simulated plan. The system file handler opens the verified copy for a separate decision. Check the actual package version and dependencies there. Opening a file does not prove installation. Retain the backup until projects, history, skills, routing and client access have been checked. Remove redundant downloads and staging copies manually after validation.

The daily check is **off by default**. Enable or disable it in the same menu. At launcher startup it checks at most once per 24 hours, displays an available version and never downloads, stops the service or installs in the background. Failed checks can be retried manually. Installation always requires an explicit local action. The check setting lives outside the engine state under `~/.config/engineer-factory`.

### First manual upgrade on native Ubuntu

An older installed helper can reject a newer Ubuntu release before it can install its replacement. Use this procedure to migrate from 0.2.0 or to replace an older helper on native Ubuntu Desktop. The guided Windows installation still requires Ubuntu-24.04 on amd64 under WSL 2. Stable `v0.2.0` is newer than both `0.1.4` and `0.2.0-alpha.5`. The release selector skips an equal or older stable version.

1. Open the [latest stable release page](https://github.com/ayrtonmsa/engineer-factory/releases/latest) and confirm it lists the intended version. If you are upgrading to 0.4.4, wait for that release and its matching assets. Use `dpkg --print-architecture` to choose `engineer-factory_<version>_amd64.deb` or `engineer-factory_<version>_arm64.deb`, substituting the version number without the `v` prefix. Download the package and `SHA256SUMS` from the same release. Verify the release identity and compare `sha256sum` output for the package with its exact entry. Obtain `scripts/install-guest.sh` from the independently verified source revision for that same release. Stop if any required file is missing or if the source, version, architecture, checksum or helper cannot be verified. Leave the installed helper untouched.
2. Finish work, disable automatic policies, close clients and confirm the service is idle. Use **Stop idle service for maintenance** where available. For an older launcher without this action, confirm that no work remains before running `systemctl --user stop engineer-factory-desktop.service`. Stop any pilot sharing the data directory as well. Check that both Factory user services are inactive and that no client can restart them during maintenance.
3. Follow [Backup and restore](#backup-and-restore) and retain the verified backup and receipt. If the old launcher has no backup action, make a complete private offline copy of `~/.local/share/engineer-factory/desktop` outside Git, preserving permissions and symbolic links. Compare the copy with the stopped original, including file contents and link targets. Secure external data separately. Stop if the backup cannot be verified. A manual copy requires manual recovery.
4. As your regular user in a graphical session with user systemd, open a terminal at the verified release source root. Set `deb` to the absolute path of the verified package and `sha` to its trusted 64-character SHA-256. Run the preview first.

```sh
bash scripts/install-guest.sh "$deb" "$sha" --preview
```

5. Check the displayed version, architecture and simulated APT changes. Stop on any failure, unexpected dependency change or request to reinstall or downgrade. If the package, environment or plan changes, repeat the preview. Only after approving the preview, run the following command separately. The helper rechecks the package and system prerequisites and uses `--no-remove` for both simulation and installation. It does not create the backup or bind this separate invocation to the earlier APT plan. Review the actual APT transaction and cancel if it differs. Enter your password only at the local sudo prompt.

```sh
bash scripts/install-guest.sh "$deb" "$sha" --install
```

6. Run `dpkg-query -W engineer-factory` and confirm the installed version matches the verified package. Reopen the launcher and verify projects, history, skills, provider routing, client grants and isolation. Reconnect each MCP client and verify from that client that it sees only the intended shared projects. Use **Test and repair** if needed. Follow the [MCP guide](MCP_GUIDE.md#manage-full-auto-from-a-phone) to check each Full Auto policy from its authorized connection. Revoke stale policies and confirm a fresh preview for each replacement, checking the client, project, paths and execution conditions. Keep automation disabled until the version, connection, project access and policy approvals are verified. Retain the backup until these checks pass. Use the maintenance menu for subsequent updates.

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

Use Node 24, dpkg, NSIS 3.10 with Unicode plugins, 7-Zip with NSIS extraction, Python 3 with Pillow, PyGObject and the Rsvg 2.0 bindings. Use the trusted digest of the matching amd64 guest package for the selected stable or alpha version. Choose an unused output path. The build extracts the result and compares both payload files before writing the final executable.

```sh
bash packaging/windows/test.sh
bash packaging/windows/build.sh "$deb" "$sha" dist/windows/Factory.exe
```

The cross-build test produces a synthetic package twice, compares the outputs and checks rejection of an invalid checksum, wrong package name, architecture, version and existing destination. Test the executable separately on Windows, including declined elevation, cancelled installation, a cold WSL setup, an existing distribution and upgrade. Confirm that no provider starts automatically and that grants survive a guest restart.

## Building the Mac assistant

Use the matching arm64 Linux guest package for the distribution build and the Python image dependencies listed above. The Linux build verifies the guest digest, Debian metadata and stable or alpha version before packaging. Preserve the original ZIP and use its independently verified digest when creating the disk image on a Mac.

```sh
# Linux
python3 packaging/macos/build.py "$deb" "$sha" dist/macos/Factory.zip
# macOS
bash packaging/macos/dmg.sh dist/macos/Factory.zip "$zip_sha" dist/macos/EngineerFactory.dmg
```

The disk image script uses native macOS tools and verifies the image. Code signing and notarization remain separate release steps. The Linux cross-build cannot validate Finder, AppleScript dialogs, macOS security policy, a real shared folder or SSH access.
