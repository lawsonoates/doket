---
name: doket
description: Organize and retrieve local files for Linear issues with Doket. Use for issue-related notes, plans, research, attachments, or resuming work on an issue.
---

# Doket

Create issue files with Doket, then write to the returned absolute path.
When resuming work, list the issue's files first. Substitute the actual issue ID.

```sh
# Create an empty document, then write its contents to the returned path
doket new ENG-123 plan.md

# Copy an existing file into the issue folder
doket add ENG-123 /tmp/findings.md

# Resume an issue
doket ls ENG-123 --json

# Locate a file, the issue folder, or the whole store
doket path ENG-123 plan.md
doket path ENG-123
doket path

# Search the text of one issue or all issues
grep -rn "retry policy" "$(doket path ENG-123)"
grep -rn "retry policy" "$(doket path)"

# Find files by name
find "$(doket path)" -type f -iname "*report*"

# List stored issues
doket ls --json
```

Files default to `~/Documents/issue-files`. Set `ISSUE_HOME` to override.
`new` and `add` refuse to overwrite existing files; choose a different filename
for separate work.

If `doket` is not installed, install it with
`curl -fsSL https://doket.dev/install | bash` or
`npm install -g @lawsonoates/doket`.
