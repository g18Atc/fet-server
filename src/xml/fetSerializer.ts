import { XMLBuilder } from 'fast-xml-parser';
import { TimetablePayload } from './schema';

const builder = new XMLBuilder({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  format: true,
});

function hasExplicitSpaceConstraints(data: TimetablePayload): boolean {
  const sc = data.spaceConstraints;
  if (!sc) return false;
  return (
    sc.roomNotAvailableTimes.length > 0 ||
    sc.activityPreferredRooms.length > 0 ||
    sc.subjectPreferredRooms.length > 0 ||
    sc.activityTagPreferredRooms.length > 0 ||
    sc.subjectActivityTagPreferredRooms.length > 0 ||
    sc.teacherHomeRooms.length > 0 ||
    sc.studentsSetHomeRooms.length > 0 ||
    sc.teacherMinGapsBetweenBuildingChanges.length > 0 ||
    sc.studentsSetMinGapsBetweenBuildingChanges.length > 0
  );
}

export function buildFetXml(data: TimetablePayload): string {
  const realCapacities = data.rooms.filter((r) => !r.virtual).map((r) => r.capacity);
  const minCapacity = realCapacities.length > 0 ? Math.min(...realCapacities) : 30;
  const defaultStudentsCount = Math.min(30, minCapacity);
  const allRoomNames = data.rooms.map((r) => r.name);

  // Build Students_List (3-level Year -> Group -> Subgroup hierarchy + legacy studentGroups)
  const yearNamesSeen = new Set<string>();
  const yearEntries: Record<string, unknown>[] = [];

  if (data.years) {
    for (const yr of data.years) {
      yearNamesSeen.add(yr.name);
      yearEntries.push({
        Name: yr.name,
        ...(yr.longName ? { Long_Name: yr.longName } : {}),
        Number_of_Students: yr.numberOfStudents || defaultStudentsCount,
        Comments: yr.comments ?? '',
        ...(yr.groups.length > 0
          ? {
              Group: yr.groups.map((grp) => ({
                Name: grp.name,
                ...(grp.longName ? { Long_Name: grp.longName } : {}),
                Number_of_Students: grp.numberOfStudents || defaultStudentsCount,
                Comments: grp.comments ?? '',
                ...(grp.subgroups.length > 0
                  ? {
                      Subgroup: grp.subgroups.map((sub) => ({
                        Name: sub.name,
                        ...(sub.longName ? { Long_Name: sub.longName } : {}),
                        Number_of_Students: sub.numberOfStudents || defaultStudentsCount,
                        Comments: sub.comments ?? '',
                      })),
                    }
                  : {}),
              })),
            }
          : {}),
      });
    }
  }

  if (data.studentGroups) {
    for (const name of data.studentGroups) {
      if (!yearNamesSeen.has(name)) {
        yearEntries.push({
          Name: name,
          Number_of_Students: defaultStudentsCount,
        });
      }
    }
  }

  // Time Constraints
  const tc = data.timeConstraints;
  const timeConstraintsList: Record<string, unknown> = {
    ConstraintBasicCompulsoryTime: {
      Weight_Percentage: 100,
      Active: true,
    },
  };

  if (tc) {
    if (tc.breakTimes.length > 0) {
      timeConstraintsList.ConstraintBreakTimes = tc.breakTimes.map((c) => ({
        Weight_Percentage: c.weightPercentage,
        Number_of_Break_Times: c.times.length,
        Break_Time: c.times.map((t) => ({ Day: t.day, Hour: t.hour })),
        Active: c.active,
        Comments: c.comments ?? '',
      }));
    }
    if (tc.teacherNotAvailableTimes.length > 0) {
      timeConstraintsList.ConstraintTeacherNotAvailableTimes = tc.teacherNotAvailableTimes.map(
        (c) => ({
          Weight_Percentage: c.weightPercentage,
          Teacher: c.teacher,
          Number_of_Not_Available_Times: c.times.length,
          Not_Available_Time: c.times.map((t) => ({ Day: t.day, Hour: t.hour })),
          Active: c.active,
          Comments: c.comments ?? '',
        })
      );
    }
    if (tc.teacherMaxHoursDaily.length > 0) {
      timeConstraintsList.ConstraintTeacherMaxHoursDaily = tc.teacherMaxHoursDaily.map((c) => ({
        Weight_Percentage: c.weightPercentage,
        Teacher_Name: c.teacher,
        Maximum_Hours_Daily: c.maxHoursDaily,
        Active: c.active,
        Comments: c.comments ?? '',
      }));
    }
    if (tc.teacherMinHoursDaily.length > 0) {
      timeConstraintsList.ConstraintTeacherMinHoursDaily = tc.teacherMinHoursDaily.map((c) => ({
        Weight_Percentage: c.weightPercentage,
        Teacher_Name: c.teacher,
        Minimum_Hours_Daily: c.minHoursDaily,
        Allow_Empty_Days: c.allowEmptyDays,
        Active: c.active,
        Comments: c.comments ?? '',
      }));
    }
    if (tc.teacherMaxDaysPerWeek.length > 0) {
      timeConstraintsList.ConstraintTeacherMaxDaysPerWeek = tc.teacherMaxDaysPerWeek.map((c) => ({
        Weight_Percentage: c.weightPercentage,
        Teacher_Name: c.teacher,
        Max_Days_Per_Week: c.maxDaysPerWeek,
        Active: c.active,
        Comments: c.comments ?? '',
      }));
    }
    if (tc.teacherMaxGapsPerWeek.length > 0) {
      timeConstraintsList.ConstraintTeacherMaxGapsPerWeek = tc.teacherMaxGapsPerWeek.map((c) => ({
        Weight_Percentage: c.weightPercentage,
        Teacher_Name: c.teacher,
        Max_Gaps: c.maxGaps,
        Active: c.active,
        Comments: c.comments ?? '',
      }));
    }
    if (tc.studentsSetNotAvailableTimes.length > 0) {
      timeConstraintsList.ConstraintStudentsSetNotAvailableTimes =
        tc.studentsSetNotAvailableTimes.map((c) => ({
          Weight_Percentage: c.weightPercentage,
          Students: c.students,
          Number_of_Not_Available_Times: c.times.length,
          Not_Available_Time: c.times.map((t) => ({ Day: t.day, Hour: t.hour })),
          Active: c.active,
          Comments: c.comments ?? '',
        }));
    }
    if (tc.studentsSetMaxHoursDaily.length > 0) {
      timeConstraintsList.ConstraintStudentsSetMaxHoursDaily = tc.studentsSetMaxHoursDaily.map(
        (c) => ({
          Weight_Percentage: c.weightPercentage,
          Maximum_Hours_Daily: c.maxHoursDaily,
          Students: c.students,
          Active: c.active,
          Comments: c.comments ?? '',
        })
      );
    }
    if (tc.studentsSetMaxGapsPerWeek.length > 0) {
      timeConstraintsList.ConstraintStudentsSetMaxGapsPerWeek = tc.studentsSetMaxGapsPerWeek.map(
        (c) => ({
          Weight_Percentage: c.weightPercentage,
          Max_Gaps: c.maxGaps,
          Students: c.students,
          Active: c.active,
          Comments: c.comments ?? '',
        })
      );
    }
    if (tc.minDaysBetweenActivities.length > 0) {
      timeConstraintsList.ConstraintMinDaysBetweenActivities = tc.minDaysBetweenActivities.map(
        (c) => ({
          Weight_Percentage: c.weightPercentage,
          Consecutive_If_Same_Day: c.consecutiveIfSameDay,
          Number_of_Activities: c.activityIds.length,
          Activity_Id: c.activityIds,
          MinDays: c.minDays,
          Active: c.active,
          Comments: c.comments ?? '',
        })
      );
    }
    if (tc.activityPreferredStartingTime.length > 0) {
      timeConstraintsList.ConstraintActivityPreferredStartingTime =
        tc.activityPreferredStartingTime.map((c) => ({
          Weight_Percentage: c.weightPercentage,
          Activity_Id: c.activityId,
          Preferred_Day: c.preferredDay,
          Preferred_Hour: c.preferredHour,
          Permanently_Locked: c.permanentlyLocked,
          Active: c.active,
          Comments: c.comments ?? '',
        }));
    }
    if (tc.activityPreferredTimeSlots.length > 0) {
      timeConstraintsList.ConstraintActivityPreferredTimeSlots = tc.activityPreferredTimeSlots.map(
        (c) => ({
          Weight_Percentage: c.weightPercentage,
          Activity_Id: c.activityId,
          Number_of_Preferred_Time_Slots: c.slots.length,
          Preferred_Time_Slot: c.slots.map((s) => ({
            Preferred_Day: s.day,
            Preferred_Hour: s.hour,
          })),
          Active: c.active,
          Comments: c.comments ?? '',
        })
      );
    }
    if (tc.activitiesSameStartingTime.length > 0) {
      timeConstraintsList.ConstraintActivitiesSameStartingTime = tc.activitiesSameStartingTime.map(
        (c) => ({
          Weight_Percentage: c.weightPercentage,
          Number_of_Activities: c.activityIds.length,
          Activity_Id: c.activityIds,
          Active: c.active,
          Comments: c.comments ?? '',
        })
      );
    }
  }

  // Space Constraints
  const sc = data.spaceConstraints;
  const spaceConstraintsList: Record<string, unknown> = {
    ConstraintBasicCompulsorySpace: {
      Weight_Percentage: 100,
      Active: true,
    },
  };

  const singleActivityRoom: Record<string, unknown>[] = [];
  const multiActivityRooms: Record<string, unknown>[] = [];
  const explicitActivityIds = new Set<number>();

  if (sc) {
    if (sc.roomNotAvailableTimes.length > 0) {
      spaceConstraintsList.ConstraintRoomNotAvailableTimes = sc.roomNotAvailableTimes.map(
        (c) => ({
          Weight_Percentage: c.weightPercentage,
          Room: c.room,
          Number_of_Not_Available_Times: c.times.length,
          Not_Available_Time: c.times.map((t) => ({ Day: t.day, Hour: t.hour })),
          Active: c.active,
          Comments: c.comments ?? '',
        })
      );
    }

    for (const c of sc.activityPreferredRooms) {
      explicitActivityIds.add(c.activityId);
      if (c.rooms.length === 1) {
        singleActivityRoom.push({
          Weight_Percentage: c.weightPercentage,
          Activity_Id: c.activityId,
          Room: c.rooms[0],
          Permanently_Locked: c.permanentlyLocked,
          Active: c.active,
          Comments: c.comments ?? '',
        });
      } else {
        multiActivityRooms.push({
          Weight_Percentage: c.weightPercentage,
          Activity_Id: c.activityId,
          Number_of_Preferred_Rooms: c.rooms.length,
          Preferred_Room: c.rooms,
          Active: c.active,
          Comments: c.comments ?? '',
        });
      }
    }

    const singleSubjectRoom: Record<string, unknown>[] = [];
    const multiSubjectRooms: Record<string, unknown>[] = [];
    for (const c of sc.subjectPreferredRooms) {
      if (c.rooms.length === 1) {
        singleSubjectRoom.push({
          Weight_Percentage: c.weightPercentage,
          Subject: c.subject,
          Room: c.rooms[0],
          Active: c.active,
          Comments: c.comments ?? '',
        });
      } else {
        multiSubjectRooms.push({
          Weight_Percentage: c.weightPercentage,
          Subject: c.subject,
          Number_of_Preferred_Rooms: c.rooms.length,
          Preferred_Room: c.rooms,
          Active: c.active,
          Comments: c.comments ?? '',
        });
      }
    }
    if (singleSubjectRoom.length > 0) {
      spaceConstraintsList.ConstraintSubjectPreferredRoom = singleSubjectRoom;
    }
    if (multiSubjectRooms.length > 0) {
      spaceConstraintsList.ConstraintSubjectPreferredRooms = multiSubjectRooms;
    }

    const singleTagRoom: Record<string, unknown>[] = [];
    const multiTagRooms: Record<string, unknown>[] = [];
    for (const c of sc.activityTagPreferredRooms) {
      if (c.rooms.length === 1) {
        singleTagRoom.push({
          Weight_Percentage: c.weightPercentage,
          Activity_Tag: c.activityTag,
          Room: c.rooms[0],
          Active: c.active,
          Comments: c.comments ?? '',
        });
      } else {
        multiTagRooms.push({
          Weight_Percentage: c.weightPercentage,
          Activity_Tag: c.activityTag,
          Number_of_Preferred_Rooms: c.rooms.length,
          Preferred_Room: c.rooms,
          Active: c.active,
          Comments: c.comments ?? '',
        });
      }
    }
    if (singleTagRoom.length > 0) {
      spaceConstraintsList.ConstraintActivityTagPreferredRoom = singleTagRoom;
    }
    if (multiTagRooms.length > 0) {
      spaceConstraintsList.ConstraintActivityTagPreferredRooms = multiTagRooms;
    }

    const singleSubjTagRoom: Record<string, unknown>[] = [];
    const multiSubjTagRooms: Record<string, unknown>[] = [];
    for (const c of sc.subjectActivityTagPreferredRooms) {
      if (c.rooms.length === 1) {
        singleSubjTagRoom.push({
          Weight_Percentage: c.weightPercentage,
          Subject: c.subject,
          Activity_Tag: c.activityTag,
          Room: c.rooms[0],
          Active: c.active,
          Comments: c.comments ?? '',
        });
      } else {
        multiSubjTagRooms.push({
          Weight_Percentage: c.weightPercentage,
          Subject: c.subject,
          Activity_Tag: c.activityTag,
          Number_of_Preferred_Rooms: c.rooms.length,
          Preferred_Room: c.rooms,
          Active: c.active,
          Comments: c.comments ?? '',
        });
      }
    }
    if (singleSubjTagRoom.length > 0) {
      spaceConstraintsList.ConstraintSubjectActivityTagPreferredRoom = singleSubjTagRoom;
    }
    if (multiSubjTagRooms.length > 0) {
      spaceConstraintsList.ConstraintSubjectActivityTagPreferredRooms = multiSubjTagRooms;
    }

    const singleTeacherHome: Record<string, unknown>[] = [];
    const multiTeacherHome: Record<string, unknown>[] = [];
    for (const c of sc.teacherHomeRooms) {
      if (c.rooms.length === 1) {
        singleTeacherHome.push({
          Weight_Percentage: c.weightPercentage,
          Teacher: c.teacher,
          Room: c.rooms[0],
          Active: c.active,
          Comments: c.comments ?? '',
        });
      } else {
        multiTeacherHome.push({
          Weight_Percentage: c.weightPercentage,
          Teacher: c.teacher,
          Number_of_Preferred_Rooms: c.rooms.length,
          Preferred_Room: c.rooms,
          Active: c.active,
          Comments: c.comments ?? '',
        });
      }
    }
    if (singleTeacherHome.length > 0) {
      spaceConstraintsList.ConstraintTeacherHomeRoom = singleTeacherHome;
    }
    if (multiTeacherHome.length > 0) {
      spaceConstraintsList.ConstraintTeacherHomeRooms = multiTeacherHome;
    }

    const singleStudentsHome: Record<string, unknown>[] = [];
    const multiStudentsHome: Record<string, unknown>[] = [];
    for (const c of sc.studentsSetHomeRooms) {
      if (c.rooms.length === 1) {
        singleStudentsHome.push({
          Weight_Percentage: c.weightPercentage,
          Students: c.students,
          Room: c.rooms[0],
          Active: c.active,
          Comments: c.comments ?? '',
        });
      } else {
        multiStudentsHome.push({
          Weight_Percentage: c.weightPercentage,
          Students: c.students,
          Number_of_Preferred_Rooms: c.rooms.length,
          Preferred_Room: c.rooms,
          Active: c.active,
          Comments: c.comments ?? '',
        });
      }
    }
    if (singleStudentsHome.length > 0) {
      spaceConstraintsList.ConstraintStudentsSetHomeRoom = singleStudentsHome;
    }
    if (multiStudentsHome.length > 0) {
      spaceConstraintsList.ConstraintStudentsSetHomeRooms = multiStudentsHome;
    }

    if (sc.teacherMinGapsBetweenBuildingChanges.length > 0) {
      spaceConstraintsList.ConstraintTeacherMinGapsBetweenBuildingChanges =
        sc.teacherMinGapsBetweenBuildingChanges.map((c) => ({
          Weight_Percentage: c.weightPercentage,
          Teacher: c.teacher,
          Min_Gaps_Between_Building_Changes: c.minGaps,
          Active: c.active,
          Comments: c.comments ?? '',
        }));
    }
    if (sc.studentsSetMinGapsBetweenBuildingChanges.length > 0) {
      spaceConstraintsList.ConstraintStudentsSetMinGapsBetweenBuildingChanges =
        sc.studentsSetMinGapsBetweenBuildingChanges.map((c) => ({
          Weight_Percentage: c.weightPercentage,
          Students: c.students,
          Min_Gaps_Between_Building_Changes: c.minGaps,
          Active: c.active,
          Comments: c.comments ?? '',
        }));
    }
  }

  const explicitSpaceProvided = hasExplicitSpaceConstraints(data);
  for (const act of data.activities) {
    if (explicitActivityIds.has(act.id)) continue;
    const roomsForActivity = act.preferredRooms ?? (explicitSpaceProvided ? undefined : allRoomNames);
    if (!roomsForActivity || roomsForActivity.length === 0) continue;

    if (roomsForActivity.length === 1) {
      singleActivityRoom.push({
        Weight_Percentage: 100,
        Activity_Id: act.id,
        Room: roomsForActivity[0],
        Permanently_Locked: false,
        Active: true,
      });
    } else {
      multiActivityRooms.push({
        Weight_Percentage: 100,
        Activity_Id: act.id,
        Number_of_Preferred_Rooms: roomsForActivity.length,
        Preferred_Room: roomsForActivity,
        Active: true,
      });
    }
  }

  if (singleActivityRoom.length > 0) {
    spaceConstraintsList.ConstraintActivityPreferredRoom = singleActivityRoom;
  }
  if (multiActivityRooms.length > 0) {
    spaceConstraintsList.ConstraintActivityPreferredRooms = multiActivityRooms;
  }

  const fetObject = {
    '?xml': { '@_version': '1.0', '@_encoding': 'UTF-8' },
    fet: {
      '@_version': '7.14.0',
      Mode: data.mode,
      Institution_Name: data.institutionName,
      Comments: data.comments ?? 'Generated by Node.js FET Wrapper API',
      Days_List: {
        Number_of_Days: data.days.length,
        Day: data.days.map((d) =>
          typeof d === 'string'
            ? { Name: d }
            : { Name: d.name, ...(d.longName ? { Long_Name: d.longName } : {}) }
        ),
      },
      Hours_List: {
        Number_of_Hours: data.hours.length,
        Hour: data.hours.map((h) =>
          typeof h === 'string'
            ? { Name: h }
            : { Name: h.name, ...(h.longName ? { Long_Name: h.longName } : {}) }
        ),
      },
      Subjects_List: {
        Subject: data.subjects.map((s) =>
          typeof s === 'string'
            ? { Name: s }
            : {
                Name: s.name,
                ...(s.longName ? { Long_Name: s.longName } : {}),
                ...(s.code ? { Code: s.code } : {}),
                Comments: s.comments ?? '',
              }
        ),
      },
      Activity_Tags_List:
        data.activityTags.length > 0
          ? {
              Activity_Tag: data.activityTags.map((t) =>
                typeof t === 'string'
                  ? { Name: t, Printable: true }
                  : {
                      Name: t.name,
                      ...(t.longName ? { Long_Name: t.longName } : {}),
                      Printable: t.printable,
                      Comments: t.comments ?? '',
                    }
              ),
            }
          : '',
      Teachers_List: {
        Teacher: data.teachers.map((t) =>
          typeof t === 'string'
            ? { Name: t }
            : {
                Name: t.name,
                ...(t.longName ? { Long_Name: t.longName } : {}),
                ...(t.code ? { Code: t.code } : {}),
                Target_Number_of_Hours: t.targetNumberOfHours,
                Qualified_Subjects:
                  t.qualifiedSubjects.length > 0
                    ? { Qualified_Subject: t.qualifiedSubjects }
                    : '',
                Comments: t.comments ?? '',
              }
        ),
      },
      Students_List: {
        Year: yearEntries,
      },
      Activities_List: {
        Activity: data.activities.map((act) => {
          const teachers = act.teachers ?? (act.teacher ? [act.teacher] : []);
          const students = act.students ?? (act.studentGroup ? [act.studentGroup] : []);
          return {
            Teacher: teachers.length === 1 ? teachers[0] : teachers,
            Subject: act.subject,
            ...(act.activityTags.length > 0
              ? {
                  Activity_Tag:
                    act.activityTags.length === 1 ? act.activityTags[0] : act.activityTags,
                }
              : {}),
            Students: students.length === 1 ? students[0] : students,
            Duration: act.duration,
            Total_Duration: act.totalDuration ?? act.duration,
            Id: act.id,
            Activity_Group_Id: act.activityGroupId ?? 0,
            ...(act.numberOfStudents !== undefined
              ? { Number_of_Students: act.numberOfStudents }
              : {}),
            Active: act.active,
            Comments: act.comments ?? '',
          };
        }),
      },
      Buildings_List:
        data.buildings.length > 0
          ? {
              Building: data.buildings.map((b) =>
                typeof b === 'string'
                  ? { Name: b }
                  : {
                      Name: b.name,
                      ...(b.longName ? { Long_Name: b.longName } : {}),
                      ...(b.code ? { Code: b.code } : {}),
                      Comments: b.comments ?? '',
                    }
              ),
            }
          : '',
      Rooms_List: {
        Room: data.rooms.map((r) => ({
          Name: r.name,
          ...(r.longName ? { Long_Name: r.longName } : {}),
          ...(r.code ? { Code: r.code } : {}),
          Building: r.building ?? '',
          Capacity: r.capacity,
          Virtual: r.virtual,
          ...(r.virtual && r.setsOfRealRooms.length > 0
            ? {
                Number_of_Sets_of_Real_Rooms: r.setsOfRealRooms.length,
                Set_of_Real_Rooms: r.setsOfRealRooms.map((set) => ({
                  Number_of_Real_Rooms: set.length,
                  Real_Room: set,
                })),
              }
            : {}),
          Comments: r.comments ?? '',
        })),
      },
      Time_Constraints_List: timeConstraintsList,
      Space_Constraints_List: spaceConstraintsList,
    },
  };

  return builder.build(fetObject);
}
