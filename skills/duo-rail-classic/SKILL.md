---
name: duo-rail-classic
description: Explain or configure the Duo Rail Classic bb plugin, which expands the bb chat into the folded iPhone Duo side rail while keeping UI clear of the camera and status bar.
---

# Duo Rail Classic

Duo Rail changes bb's layout on a folded iPhone Duo. The cover screen keeps a
side rail. The top of the rail holds the camera and the iOS status bar (time,
battery, wifi). iOS reports the rail to the bb WebView as a left or right
safe-area inset, so bb normally stops the whole UI short of it.

When the rail is expanded, the plugin:

- lets the transcript and composer fill the rail below the camera area
  (`sideInset`, default 0, keeps a strip clear if needed);
- keeps the thread header beside the camera area, never under it;
- covers the camera area with an opaque cap in the theme background, so the
  transcript scrolls under it instead of colliding with the status icons.

With a bb iOS app that supports native rail expansion (it advertises the
`rail-expansion` capability; iOS 27.1+), expanding goes further: the plugin
asks the app (`set-rail-expanded`) to turn the folded iPhone's vertical bar
off. iOS then draws the status bar across the top and removes the rail inset,
so bb uses the full width with its header below the status bar. Restore turns
the vertical bar back on. There is no separate app setting: the plugin's
expand/restore choice is the only switch, saved per device. The plugin keeps
track of the rail side while the inset is gone. On the folded screen, Restore sits in the upper-left corner of the top band.
With the rail restored, Expand sits in the side rail, just below the camera
and status block. The plugin uses the app's top
bar guide (`topBar`) for where the time starts. Without it, it uses the left
edge of the reported status pill; if only a small camera cut-out is reported,
it leaves 160pt for the time and icons. When both the guide and a pill are
reported, the reserved region starts at whichever left edge is farther left.
The area right of the time stays reserved through the full top band even when
the pill is shorter.

On the unfolded screen the layout follows Orca: the page uses the top of the
screen. bb's thread header (title, its "…" menu and controls) and the sidebar's
header share the clock's row, vertically centred on it, and stop before the
time. If the whole header doesn't fit there (for example with the sidebar
open), only the title and its menu stay in that row and bb's other controls
drop to the line below. Each split-pane header follows that rule on its own.
A pane that does not reach the clock keeps its normal title width and gains
no extra reserve. The page still uses the top row in that case, including a
single pane beside a right-hand panel. The window panel toggle stays out of
the status bar: it sits in the top-right header's spacer when that spacer is
clear, and just below the status band when it is not. If any pane that reaches
the clock
cannot fit even its title and menu, the whole page stays below the status
band. A panel on the right that reaches the status bar
(such as Taskboard) starts below it; the chat and sidebar keep the top.
Restore sits in the left side rail just above bb's Settings button, with a
small 16px icon and a 36pt touch area; the rail's icon list is shortened by
the button's height so nothing sits under it (every icon still scrolls into
view). Without a docked rail (bb's compact layout), it
sits beside bb's sidebar toggle. While the keyboard is up, Restore stays where
it was; it re-anchors when the keyboard closes or the width changes. "Unfolded" means a
window at least 600pt wide, or an app top bar guide at least 450pt wide.
Opening the keyboard changes neither. When that band is too thin to hold the
button (the unfolded screen), the button goes just below bb's header row at
the right edge. The button stays after a page reload. The plugin restores the
vertical bar when `mode` is `off` or the plugin is disabled or removed, but
not when the page reloads or the plugin is reloaded or updated. Requests are sent one at
a time, and rapid taps collapse to the last choice. If a request fails, the
plugin falls back to the CSS expansion.

A cold launch on the unfolded screen restores automatic expansion or a saved
expanded choice using the last detected rail side, even before a side inset
appears. An explicit restored choice stays restored; without rail history,
the plugin waits until it detects a rail.

Older apps and browsers keep the CSS expansion above; the iOS status bar stays
in the rail there.

## Detection

A bb iOS app that reports its window layout (`window.bb.native.windowLayout`)
names the vertical bar directly: there is a rail while the bar has an edge and
is not turned off, and its width is the side safe-area inset. The reported
occlusions (camera, Live Activities, the status column) give the height of the
block the cap covers.

Older apps and browsers fall back to inset detection: a rail is a left or
right safe-area inset while the window is portrait, or in landscape on an
unfolded Duo (shorter screen or window side of at least 500pt). A notched
single-screen iPhone in landscape is not treated as a rail. Nothing changes on
devices without a rail.

## Toggle

A small round icon button toggles the layout: it expands into the rail or
restores it. Where it sits depends on the screen (see above). The choice is
stored per device in localStorage. The button is hidden when no rail is detected, when `mode` is
`off`, and while a bb sheet or dialog is open.

While the rail is not expanded, a second button below it opens bb's sidebar.
It clicks bb's own sidebar trigger, since the plugin SDK has no sidebar API.
It is hidden while expanded, when `mode` is `off`, and while the sidebar or any
other sheet or dialog is open.

## Usage rings

Restore the side rail on either Duo screen to see provider usage below the
controls. With native expansion on the unfolded screen, the rings appear
above Restore when the navigation rail is docked.
The ring number is the percentage left, with a reset countdown
and a pace mark for a known weekly reset. Tap for the usage window, percentages
used and left, reset time, available pacing details, a week-to-date usage
history graph against even pace, and Refresh. For Antigravity, a dotted line estimates
usage from 100% remaining at the start of the week to the first reading,
or to the current reading if there is no history. This needs a weekly reset
time. Estimates never count toward the 24-hour total. Other providers need
two readings for a graph. The Weekly Usage source also offers Hide provider, which updates
its visibility setting.
The stack scrolls when the rail runs out of space. Opening a bb sheet hides the rings.

Duo Rail reads cached Weekly Usage data and honors its hidden providers. It
uses the enabled providers from Usage Tracker Plus, or from Usage Tracker if
Plus is unavailable, when Weekly Usage is not installed. A dash
means no usage window was reported and an exclamation mark means the reading
failed or needs sign-in.

## Focus-zoom stopgap

On iOS WebKit the plugin adds `maximum-scale=1` to the page's viewport (unless
it already sets one) and restores it when unloaded. This applies whatever the
`mode`, on every iOS device. It stops iOS zooming in whenever a field gets
focus on wide screens such as the unfolded Duo. bb only sizes fields to 16px
below 768pt, and while zoomed, bb's layout stops following the keyboard.
Trade-off: inside the bb iOS app it usually also disables pinch-to-zoom on
the page.

## Settings

Change these in Settings → Plugins → Duo Rail Classic, or with `bb plugin config duo-rail-classic set <key> <value>`:

- `mode`: `auto` (default) expands whenever a rail is found; `manual` waits
  for the toggle; `off` never changes the layout.
- `cameraAreaHeight`: height in points of the camera + status bar block at the
  top of the rail, 0–400, default 240. The cap covers it and the toggle sits
  just below it. Only a fallback: a bb iOS app that reports its window layout
  measures the block itself.
- `showUsageRings`: show provider usage in folded and unfolded rails, default `true`.
  Run `bb plugin config duo-rail-classic set showUsageRings false` to turn them off.
- `sideInset`: points kept clear on the rail side while expanded, 0–120,
  default 0.

### Weekly pace colors

Open **Settings → Plugins → Duo Rail Classic** to change the three pace colors.
Use six-digit hex values. For example, run
`bb plugin config duo-rail-classic set paceYellow '#DEB43B'` to restore the default yellow.

- `paceGreen` (#70B789) covers usage below pace and up to 5 percentage points ahead.
- `paceYellow` (#DEB43B) covers more than 5 through 10 points ahead.
- `paceRed` (#EF6262) covers more than 10 points ahead.

The ring, meter and graph share the same color. For example, using 24% of
a quota after 16% of the week puts you 8 points ahead, in yellow. The graph
shows quota remaining. Its diagonal marks even pace, the vertical line marks
now, and dotted colored segments bridge gaps longer than 30 minutes.
The 24-hour change appears only when readings near both endpoints exist.
Without a usable weekly reset, the ring uses the same colors based on usage
alone (green below 75%, yellow from 75% to under 90%, red from 90%).
