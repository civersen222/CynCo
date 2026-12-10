// A part turned inside a module that is itself placed and turned (the hinge of 2026-12-10), and one never turned.
module arm() { translate([10, 0, 5]) rotate([0, 20, 0]) cube([4, 6, 30]); }
translate([50, 0, 0]) rotate([0, 0, 90]) arm();
translate([0, 0, 0]) cube([5, 5, 5]);
// A part whose own line has no rotate, turned by the call that places its module.
module plate() { translate([1, 0, 0]) cube([8, 2, 1]); }
translate([0, 30, 0]) rotate([0, 0, 45]) plate();
// A part two calls deep whose only rotate is on the outer call: it has no hinge (the outer call turns more than this part).
module inner() { translate([2, 0, 0]) cube([1, 1, 1]); }
module outer() { translate([0, 5, 0]) inner(); }
translate([0, 60, 0]) rotate([0, 0, 30]) outer();
