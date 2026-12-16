# Finding and saving files

## Search within a Space

The Files view continues to search the current Space. When the local scan hits its limit, Windows Search or Spotlight can supply additional verified filenames. Phaethon’s agent can also search by filename and see the relative path, size, and modification time. Its existing content search returns line excerpts, including imported OCR text. Searches in another Space still require a folder grant. Agent search skips excluded folders and Phaethon’s state, checks symlinks and stale results, and uses the local scan whenever the system index is unavailable. Linux uses the local scan. [Windows Search index queries](https://learn.microsoft.com/en-us/windows/win32/search/using-sql-and-aqs-to-query-the-index) and [Apple Spotlight query syntax](https://developer.apple.com/library/archive/documentation/Carbon/Conceptual/SpotlightQuery/Concepts/QueryFormat.html).

- File approval now binds to the reviewed destination and its filesystem identity and timestamps. If a destination appears, changes, or resolves to a different file during review, request approval again.
