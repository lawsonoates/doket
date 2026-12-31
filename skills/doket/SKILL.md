---
name: doket
description: Organize projects with Doket. Use for notes, research, decisions, attachments, or resuming a project.
---

# Doket

A project is a directory. When resuming work, list the files first and use
their names to decide what to read.

```sh
# Find a project and list its files
doket ls --json
doket ls "Japan trip" --json

# Create an empty file, then write to the returned path
doket new "Japan trip" "Why we chose Kyoto over Osaka"

# Copy an existing file
doket add "Japan trip" "./tickets.pdf" "Train reservations from Tokyo to Kyoto in April"

# Locate the project or a file
doket path "Japan trip"
doket path "Japan trip" "001.why-we-chose-kyoto-over-osaka.md"
```

Aim for 6–16 words describing the finding, decision, or question. Doket adds the
number and extension. `new` defaults to Markdown. `add` keeps the source
extension. Use `--ext csv` to create a CSV or import one without an extension.
