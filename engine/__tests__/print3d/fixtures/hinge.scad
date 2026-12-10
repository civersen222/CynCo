// A part turned inside a module that is itself placed and turned (the hinge of 2026-12-10), and one never turned.
module arm() { translate([10, 0, 5]) rotate([0, 20, 0]) cube([4, 6, 30]); }
translate([50, 0, 0]) rotate([0, 0, 90]) arm();
translate([0, 0, 0]) cube([5, 5, 5]);
