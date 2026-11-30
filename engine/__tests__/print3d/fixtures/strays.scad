// A small robot-like model with the fault of the robot chat of 2026-11-29 (F258):
// a helper module puts a stray cube at one corner of everything built with it.
c = 3;
module faceted_box(w, d, h) {
  translate([-w / 2, -d / 2, 0]) cube([w, d, h]);
  translate([-w / 2 - c, -d / 2 - c, 0]) rotate([0, 0, 45]) cube([2 * c, 2 * c, h]);
}
module body() {
  difference() {
    faceted_box(20, 12, 14);
    translate([0, -7, 7]) rotate([-90, 0, 0]) cylinder(h = 4, r = 2, $fn = 12);
  }
}
body();
translate([0, 0, 14]) faceted_box(12, 8, 8);
for (sx = [-1, 1]) translate([sx * 6 - 2, -3, -4]) cube([4, 6, 4]);
*translate([0, 0, 30]) sphere(2);
