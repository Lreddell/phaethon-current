# Connected apps for coding agents

In **Settings → Mail & connectors → Connected apps**, open ChatGPT apps or Claude connectors and connect Gmail or Outlook there if your account offers it. Select **Manage**, choose a Space, and refresh. Both panels list connected apps that the selected coding agent can use. App discovery and consent happen on the provider’s site, and Space access starts off. Claude connectors report which tools are read-only. Grant access only to connectors you trust.

A grant applies to one vault, space, provider and coding-agent connection. Changing connections requires refreshing the list. Codex respects disabled tools and approval preferences. Claude Code checks the connector identity and reported permissions again before a read. The host can mislabel a tool, so review each connection before allowing it.

## Check access

If an app is missing, check the signed-in connection in **AI & Models**. Return to **Connected apps**, choose the intended space and select **Refresh**. An app marked **Disconnected** still has a saved grant but is unavailable on that connection. Remove its grant here if you no longer want it available in this space. Revoke the account connection on the provider’s site to disconnect it there.

## Browsing large Claude catalogs

`list_claude_connectors` returns up to 30 connectors per page and 20 tools per connector. Use the response’s `nextOffset` as `offset` for the next connector page. To see the remaining tools for one connector, pass its ID as `connector` and its `nextToolOffset` as `toolOffset`. Continue until the corresponding offset is absent. Listing tools does not run them.
