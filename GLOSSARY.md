# YT Catchup

A viewing dashboard that shows the latest uploads from the channels a user is subscribed to, with custom Lists and a catch-up autoplay queue.

## Language

**Release**:
A `v`-prefixed version tag (for example `v0.5.0`) on a commit of `main` that was live at ytcatchup.com when it was tagged. One version number covers the whole app.
_Avoid_: Build, deploy (a deploy is the act of going live, a Release is the label for it)

**Invite only**:
The state where signing in requires an invite code, kept in place to protect the YouTube API quota. Lifting it makes the app open to the public.
_Avoid_: Private beta, waitlist

**Demo**:
The login-free, fake-data copy of the app at `/demo` that anyone can try.
_Avoid_: Sandbox, preview

**List**:
A named set of channels the user subscribes to, made and edited by the user, with its own queue of videos.
_Avoid_: Playlist (a YouTube playlist is a different thing)

**Suggestion**:
One AI proposed change to the user's Lists, shown on the home page: either a new List with a name and channels, or channels to add to an existing List. The user accepts or hides each one. Up to three exist at a time, and regenerating replaces all of them.
_Avoid_: Recommendation
