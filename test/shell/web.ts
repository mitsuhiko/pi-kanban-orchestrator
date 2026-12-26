// Stands in for a shell (Radius, the Pi apps) that shares its title bar with the page on a phone: it keeps a place for
// the app's rail button at the left, and has controls of its own around the area it leaves to the page.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { HostPhoneRail } from "@earendil-works/pi-roam/v1/web/chrome";

export default defineFacet((_host, self) => {
	self.contribute(HostPhoneRail, 8);
	const { style } = document.documentElement;
	for (const [name, value] of [
		["x", "106px"],
		["y", "0px"],
		["width", `${innerWidth - 106 - 48}px`],
		["height", "48px"],
	] as const)
		style.setProperty(`--titlebar-area-${name}`, value);
});
