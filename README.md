# Duo Rail Classic

The original gsxdsm Duo Rail, published under a new ID. For custom buttons and newer features, use [Duo Rail Plus](https://github.com/gsxdsm/bb-plugin-duo-rail-plus). Run only one Duo Rail plugin at a time, because they share the same screen space.

A bb plugin for the folded iPhone Duo. It expands the bb chat into the cover
screen's side rail and keeps the header and other UI clear of the camera and
the iOS status bar at the top of the rail. With a bb iOS app that supports native rail
expansion (iOS 27.1+), expanding also asks the app to turn the vertical bar
off, which moves the status bar to the top of the window and removes the
rail; Restore turns it back on. Older apps keep the CSS expansion and the
status bar stays in the rail.

See [skills/duo-rail-classic/SKILL.md](skills/duo-rail-classic/SKILL.md) for detection,
the toggle and the settings.

It also carries a stopgap for iOS zooming in on field focus on wide screens
(adds `maximum-scale=1` on iOS WebKit, which usually also disables pinch-to-zoom
in the bb iOS app).

## How it works

bb pads its shell with Tailwind classes such as
`pr-[env(safe-area-inset-right)]`. A content script measures the safe-area
insets with a hidden probe. When it finds a side inset in portrait, or in landscape on an unfolded Duo (the rail), it
sets `data-bb-duo-rail` on `<html>`, and `data-bb-duo-rail-expanded` while
expanded. In expanded mode a stylesheet drops the shell's side inset, gives
the header row a margin equal to the rail, and shows an opaque cap over the
camera area (`cameraAreaHeight`). A toggle button, positioned in the rail
from the measured inset, switches modes per device. Disabling the plugin
removes the style, probe, cap, button and attributes.

On an unfolded cold launch, a previously detected rail side lets the plugin
restore automatic expansion or a saved expanded choice before a side inset
appears. An explicit restored choice stays restored. Devices without rail
history keep the normal layout until a rail is detected.

On the unfolded screen, each split-pane header shares the status row and stops
before the clock, including a status pill that starts left of the time.
A pane that does not reach the clock keeps its normal layout, and the page
keeps the top row, including beside a right-hand panel. The window panel
toggle stays clear of the status bar. If any pane
that reaches the clock cannot fit, the page uses the normal layout below the
status band.

## Usage rings

Restore the side rail on either Duo screen to see usage below the controls.
When the unfolded screen is expanded natively, rings also appear in the
docked navigation rail above Restore. The stack scrolls to reach extra providers.
Each ring shows the percentage left and the time to reset.
A pace mark appears when the provider reports a weekly reset. Tap a ring for
the usage window, percentages used and left, pacing details, a week-to-date
usage history graph against even pace, and Refresh. For Antigravity, a dotted line estimates
usage from 100% remaining at the start of the week to the first reading,
or to the current reading if there is no history. This needs a weekly reset
time. Estimates never count toward the 24-hour total. Other providers need
two readings for a graph. Weekly Usage also
offers Hide provider, which updates its shared visibility setting. A missing
reading is shown as a dash or a warning.

The rings reuse Weekly Usage's cached readings and provider visibility
settings. If Weekly Usage is unavailable, Duo Rail reads the enabled providers
from Usage Tracker Plus, or from Usage Tracker if Plus is unavailable. Turn the rings off in Settings → Plugins → Duo Rail Classic or run
`bb plugin config duo-rail-classic set showUsageRings false`.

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

## Install

```
bb plugin install git:https://github.com/gsxdsm/bb-plugin-duo-rail.git@^0.6.0
```

## Develop

```
npm install --include=dev
bb plugin install .
bb plugin dev
```

## License

Apache-2.0
