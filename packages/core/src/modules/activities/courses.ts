import type { ActivityModule } from "../types.ts";

/** Courses activity module: course catalog and enrolments (usable by sailing, rowing, gyms, …). */
export const COURSES_MODULE: ActivityModule = {
  id: "courses",
  capabilities: ["courses"],
};
