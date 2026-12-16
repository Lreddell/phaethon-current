# Desktop workflows

## Register a local workflow

In **Settings › Automations › Scripts**, choose **Add script** and pick a `.ps1` file on Windows or a `.sh` file on Linux. Review its path and add it. Its run button opens the script's path and an optional JSON input. The script receives UTF-8 JSON on standard input and returns text on standard output. Phaethon runs the script from its own directory without elevating privileges. Windows PowerShell applies its existing execution policy. [Microsoft PowerShell execution policies](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_execution_policies).

For example, a PowerShell script can read input with `[Console]::In.ReadToEnd() | ConvertFrom-Json`. A shell script can consume standard input with a JSON parser it already uses. Phaethon times out after two minutes and offers **Stop** while a script is running. Register the file again after editing or moving it. An audit records the script name, time and completion status on this device. It omits input and output. Removing a registration leaves the file intact.

On macOS, open **Settings › Automations › Shortcuts agents may run**. Choose the space and grant access to an installed shortcut by name. A chat can request only a shortcut granted to that space. Each run asks on an approval card in the conversation, showing the text input (up to 1,500 characters); it has no Always allow. Scheduled tasks cannot invoke Shortcuts. The shared workflow history records completed, interrupted and failed runs. [Apple Shortcuts command-line guide](https://support.apple.com/guide/shortcuts-mac/run-shortcuts-from-the-command-line-apd455c82f02/mac).

On Windows, **Settings › Automations › Power Automate flows** accepts the run URL from a flow’s Properties panel. The URL must contain the environment ID and flow ID. Its run button requests an attended run. Power Automate handles sign-in, licensing, input prompts, confirmation, cancellation and completion. Phaethon records when it requested the launch and labels it accordingly. Check the Power Automate console for the result. A real run requires a signed-in, licensed installation and access to the registered flow. [Microsoft desktop flow run URLs](https://learn.microsoft.com/en-us/power-automate/desktop-flows/run-desktop-flows-url-shortcuts).

## Relaunch for scheduled tasks

When enabled, the system checks every 15 minutes and can reopen Phaethon after you quit, even if no task is due. Phaethon stays running. Turn this off before uninstalling, particularly on macOS so Phaethon removes the LaunchAgent. Scheduled shortcuts still need your approval.

In the packaged Windows app, enable **Settings › Notifications › Relaunch for scheduled tasks** to register a per-user task for the current Phaethon installation. Windows checks every 15 minutes while that user is signed in. The task starts Phaethon without a window when it was closed. It sends a scheduler check to Phaethon if it was already running. The task does not wake a sleeping computer. Phaethon checks schedules on resume. Use **Turn off** to remove the task or **Fix** if the registration changed. A normal uninstall removes the task and its opt-in marker. [Windows Task Scheduler settings](https://learn.microsoft.com/en-us/windows/win32/taskschd/tasksettings).

The same setting is available to packaged macOS and Linux apps. macOS uses a per-user LaunchAgent in the signed-in Aqua session. Move Phaethon to a permanent Applications folder first. Linux uses a systemd user timer tied to the graphical session. An AppImage must stay at a permanent path. Both adapters launch Phaethon with the same scheduler entry point and keep its automation permissions in force. Turn the feature off before dragging a macOS app to Trash or removing a Linux AppImage. Those removal methods have no uninstaller callback. [Apple LaunchAgents](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html) and [systemd user timers](https://www.freedesktop.org/software/systemd/man/latest/systemd.timer.html).

Phaethon owns the schedules and job permissions. It runs the latest missed slot within 24 hours, skips nonexistent local times when clocks move forward, and uses the first occurrence of repeated local times. A job interrupted by a process exit is shown as interrupted and is eligible for its next slot. Existing checks for paused automations, model access and unattended operations still apply.

## Import from File Explorer

In the packaged Windows app, turn on **Settings › Desktop integrations › Send to Phaethon**. In File Explorer, select files and choose **Show more options › Send to › Phaethon - Import files**. Phaethon shows the filenames and asks which space to copy them to. The request accepts up to 20 regular local files totaling up to 256 MB. Files already in the vault, directories, network paths, and symbolic links are skipped. The original files stay in place. [Windows Send To known folder](https://learn.microsoft.com/windows/win32/shell/knownfolderid) and [Electron shortcut creation](https://www.electronjs.org/docs/latest/api/shell#shellwriteshortcutlinkshortcutpath-operation-options-windows).

Turn the switch off to remove the shortcut, or choose **Fix** after moving the app. The shortcut belongs to the current Windows user and is removed by normal uninstall.

## Inspect accessible controls on Windows

In **Settings › Desktop integrations › Control another app**, choose **List open windows**, pick a window and choose **Show controls**. You can search its controls by name and role. A control can offer **Activate**, **Set text**, or **Scroll** when its Windows UI Automation pattern supports the operation. Every action requires review. **End access** closes inspection, and a grant expires after five minutes. After an action, **Refresh** before choosing another control. [Windows UI Automation control patterns](https://learn.microsoft.com/en-us/dotnet/framework/ui-automation/ui-automation-control-patterns-overview).

Inspection and actions are limited to the selected visible window in the current unlocked session. The helper verifies the window and control again just before applying a change. It skips elevated apps, system sign-in and shell surfaces, and password controls. It reads accessibility labels and never retrieves text input values. Some older apps expose only unclassified panes and have few available controls. The integration is attended and uses no CLI agent tools.

- Registered scripts run with the current user’s permissions. Phaethon verifies the approved file’s hash before launch and passes structured input through standard input. Trust in dependencies the script loads remains with the user. Script registration is device-local. Existing Shortcuts grants and schedules retain their original storage.
