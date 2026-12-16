# Mail and calendar

## Connect mail for coding-agent chats

Coding agents can read mail through apps connected to the person’s ChatGPT or Claude account: see [Connected apps for coding agents](CONNECTED-APPS.md). Sending mail and saving a mailbox draft use a separately configured account under **Mail apps** and the existing draft approval.

On macOS, **Mail apps** shows Apple Mail and supported classic Outlook installations. On Windows it shows classic Outlook when that integration is available. Open the mail app and sign in there first, then connect it from Phaethon and assign an account to a space. Existing account assignments, drafts, and Shortcuts grants continue to use their stored identifiers.

The Outlook adapters on both platforms use the original Outlook message for a threaded reply and send from the selected account to the reviewed recipients. On macOS, the Outlook adapter needs a compatible Legacy Outlook installation and profile. For Exchange Online accounts on a Mac, use Apple Mail or connect through Microsoft Graph. [Microsoft’s Legacy Outlook for Mac support timeline](https://support.microsoft.com/en-us/outlook/end-of-support-for-legacy-outlook-for-mac).

Outlook or Microsoft 365, Gmail and Other mail provider sit under **Mail apps** and connect directly. Browser sign-in without a per-user setup file or app ID requires OAuth registrations provisioned and approved for distribution by the project maintainers.

## Connect Microsoft mail directly

1. In Microsoft Entra, use a public client application registration that supports the account type you plan to connect. Add `http://localhost/oauth/callback` under **Mobile and desktop applications**. The port is assigned locally at sign-in. Configure delegated Microsoft Graph permissions for the operations you need. A tenant may require administrator consent. [Microsoft desktop app registration](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-registration) and [redirect URI restrictions](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url).
2. In **Settings › Mail & connectors › Outlook or Microsoft 365**, enter the Entra application ID in **App ID from your organization** and select **Sign in**. Finish in the browser. Initial consent requests `Mail.Read` and allows account-scoped searches and reads. The display address comes from the Microsoft sign-in identity and may be the account’s UPN.
3. Assign the account to each space that needs it. **Allow sending** on the connection requests `Mail.Send`. **Allow mailbox drafts**, in the account’s **…** menu, requests `Mail.ReadWrite` and lets you save a copy to the Microsoft mailbox Drafts folder. Turn on **Let agents send mail** under **Sending** as well. [Microsoft Graph delegated permissions](https://learn.microsoft.com/en-us/graph/permissions-reference).
4. On a draft, review the sender, recipients, body, and attachments, then press **Send**. Phaethon shows when Microsoft accepts a message. Check Sent Items for the result. Graph attachments are capped at 2.5 MB together. The threaded send path supports one original sender with no CC, BCC, or attachments. Use a new message for those cases. [Microsoft Graph sendMail](https://learn.microsoft.com/en-us/graph/api/user-sendmail?view=graph-rest-1.0).
5. Use **Sign in again** in the account’s **…** menu if authorization expires. **Disconnect** deletes the local token cache and removes the Phaethon space assignments for the connection. Manage tenant-level consent in Microsoft Entra.

For **Classic Outlook for Windows**, open classic Outlook and sign in to the desired profile first. In **Mail & connectors**, enable it, refresh accounts, and assign the account to a space. The adapter uses that account’s delivery store and registered sender. New Outlook does not provide the classic Outlook Object Model. Use Microsoft Graph for Microsoft mail on that client. [Microsoft’s classic and new Outlook comparison](https://support.microsoft.com/en-us/office/feature-comparison-between-new-outlook-and-classic-outlook-de453583-1e76-48bf-975a-2e9cd2ee16dd).

## Connect Gmail directly

Enable the Gmail API in your Google Cloud project, configure the consent screen, and create a **Desktop app** OAuth client. Add the Gmail account as a test user if the project is in testing mode. In **Settings › Mail & connectors › Gmail**, select **Choose sign-in file** for the downloaded client JSON and finish in the browser. Then assign the account to the spaces that need it. Phaethon stores the client credential and refresh token in the OS keychain. **Allow sending** grants `gmail.send`. **Allow mailbox drafts** grants `gmail.compose` so Phaethon can save a reviewed message in Gmail Drafts. Phaethon’s send action still requires the separate send grant and the existing outbox approval. [Google desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app) and [Gmail API scopes](https://developers.google.com/workspace/gmail/api/auth/scopes).

Gmail read and draft scopes are restricted, and sending is sensitive. Public distribution needs Google’s OAuth verification and may need a security assessment if data is stored or transmitted through servers. When an agent in an assigned space reads a message, the requested content can be sent to the selected model connection. A development OAuth client is intended for its permitted test accounts. No Google client credential ships with this app. [Google’s restricted scope verification requirements](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification).

## Connect another mail provider

Use **Settings › Mail & connectors › Other mail provider** when your provider supports app-specific passwords. Enter the full email address and the provider’s public IMAP hostname. Select **Connect** and enter the app password in the desktop prompt. On Linux, the desktop must have Zenity and an available display to open the prompt. The app password is stored in the OS credential store. Phaethon verifies the server certificate and connects using TLS on port 993.

Assign the account to the spaces that need it. Search checks the most recent 500 envelopes in the selected mailbox. Opening a message reads it without changing its read status. The maximum message size is 6 MB. Drafts stay in Phaethon.

To send, select **Allow sending** beside the account and verify the provider’s SMTP submission hostname and encrypted port. Use port 465 for TLS or 587 for required STARTTLS. Verification authenticates without sending a message. Each send still requires the existing draft approval and countdown. Choose **Stop sending** to remove the SMTP credential or **Disconnect** to remove both credentials and the account’s space assignments. [ImapFlow TLS options](https://imapflow.com/docs/api/imapflow-client/) and [Nodemailer TLS options](https://nodemailer.com/smtp#tls-options).

## Connect a calendar

For calendar questions in chat, open **Settings › Calendar › Calendars in chat**. Connect a calendar on ChatGPT or Claude with your usual browser sign-in, refresh the matching row, and choose what the selected space can read. Use the same account in Codex or Claude Code. [ChatGPT apps](https://help.openai.com/en/articles/11487775-apps-in-chatgpt) and [Claude Code managed connectors](https://code.claude.com/docs/en/mcp).

**Direct calendar accounts** signs Phaethon in to a calendar directly. If your organization supplies a registration, open **Outlook or Microsoft 365**, enter its application ID in **App ID from your organization** and select **Sign in**. The app registration uses the same loopback redirect as Microsoft mail. Calendar sign-in requests `Calendars.Read`. [Microsoft Graph calendar permissions](https://learn.microsoft.com/en-us/graph/permissions-reference#calendarsread).

For Google Calendar, enable the Calendar API in a Google Cloud project and configure its OAuth consent screen. Create a **Desktop app** OAuth client and download its JSON. In **Settings › Calendar › Google Calendar**, select **Choose sign-in file** and finish sign-in in the browser. Phaethon stores the client credential and refresh token in the OS keychain. If the project is in testing mode, add the intended account as a test user. A public app may require Google verification or Workspace administrator approval. [Google desktop OAuth](https://developers.google.com/identity/protocols/oauth2/native-app) and [Calendar scopes](https://developers.google.com/workspace/calendar/api/auth).

## Permissions and migration

- Graph uses browser-based authorization with PKCE, state validation, and a loopback callback. Tokens stay in the OS credential store. The local metadata file records connection identifiers, display fields and granted scopes. Its namespace is scoped to the vault path and app channel. The Graph API client constrains request destinations and refuses redirects.
- Gmail and Google Calendar also use desktop PKCE and independent scopes. IMAP/SMTP binds app passwords to the reviewed account and host in the keychain. The native prompt returns the password straight to the core, which stores it in the keychain. Connections pin a public address and verify TLS against the server hostname.
- Space assignments are checked before mailbox reads and again at send time. Draft approval is tied to the displayed revision. Phaethon stages the reviewed attachment contents for delivery and detects edits since approval. Timers created by earlier builds without recorded approval revert to drafts. Ambiguous send attempts remain locked and direct the user to Sent Items. Existing connector IDs and mail settings files remain readable.

## Verification scope

The automated checks use test accounts and scripted provider responses. Live sign-in and delivery require credentials and consent for each provider. Use a test mailbox to verify sending. See [Connected apps](CONNECTED-APPS.md) for per-space access and connector discovery.
