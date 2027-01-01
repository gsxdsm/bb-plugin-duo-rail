On a folded iPhone Duo the cover screen keeps a side rail beside the camera. iOS reports it to the bb app as a safe-area inset, so bb normally leaves the whole rail empty. Duo Rail Classic lets the conversation use that space without putting anything under the camera or the status bar.

## What it does

- **Expands the chat into the rail.** Below the camera area, the transcript and the composer run to the edge of the screen.
- **Keeps the camera area clear.** The thread header stops beside the camera and the iOS status bar. An opaque cap in your theme's background colour covers that block, so text scrolls under it instead of under the clock and battery icons.
- **Rail buttons.** A button in the rail, just below the camera area, switches between expanded and restored. While the rail is restored, a second button opens bb's sidebar. Both hide while a sheet or dialog is open.

The plugin acts when it finds a side inset in portrait, or in landscape on the unfolded Duo. Notched single-screen iPhones in landscape and every other device are left alone.

## Settings

- **Mode**: Auto expands whenever a rail is found, Manual waits for the button, Off disables the plugin.
- **Camera and status bar area height**: the block the cap covers and the buttons sit below. Default 240pt.
- **Rail-side inset**: points to keep clear on the rail side while expanded. Default 0.

With a bb iOS app that supports native rail expansion (iOS 27.1 or later), expanding also moves the status bar to the top of the window and gives bb the full width; Restore puts it back in the rail. Older apps keep the status bar in the rail, and the plugin keeps bb's interface clear of it.

## Usage rings

Restore the rail and tap a provider to check your remaining allowance, reset time, daily budget and weekly graph. Dotted lines mark estimates. Set your own pace colors in plugin settings.

Install Weekly Usage for weekly history or Usage Tracker Plus or Usage Tracker for current readings. Quotas depend on the providers you sign into and may require a paid plan. The rail layout works without either usage plugin.

## Which Duo Rail to install

For custom buttons and newer features, install [Duo Rail Plus](https://github.com/gsxdsm/bb-plugin-duo-rail-plus) instead. Run only one Duo Rail plugin at a time, because they share the same screen space.
