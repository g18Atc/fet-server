import { Router } from 'express';

export const fetCatalogRouter = Router();

fetCatalogRouter.get('/api/fet/catalog', (_req, res) => {
  res.json({
    engine: 'FET',
    targetVersion: '7.14.0',
    modes: ['Official', 'Mornings-Afternoons', 'Block-Planning', 'Terms'],
    limits: {
      maxDaysPerWeek: 1000,
      maxHoursPerDay: 1440,
      maxSubgroups: 30000,
      maxActivities: 500000,
      maxRooms: 30000,
      maxBuildings: 30000,
      weightRange: [0, 100],
    },
    studentHierarchyLevels: ['YEAR', 'GROUP', 'SUBGROUP'],
    csvEntities: {
      export: ['teachers', 'students', 'subjects', 'rooms', 'activities', 'timetable'],
      import: ['subjects', 'activity-tags', 'teachers', 'rooms', 'students'],
    },
    views: ['teachers', 'students', 'rooms', 'days', 'conflicts'],
    constraints: {
      time: [
        { type: 'ConstraintBasicCompulsoryTime', scope: 'global', requiredFields: [] },
        { type: 'ConstraintBreakTimes', scope: 'global', requiredFields: ['Number_of_Break_Times', 'Break_Time'] },
        { type: 'ConstraintTeacherNotAvailableTimes', scope: 'teacher', requiredFields: ['Teacher', 'Number_of_Not_Available_Times', 'Not_Available_Time'] },
        { type: 'ConstraintTeacherMaxHoursDaily', scope: 'teacher', requiredFields: ['Teacher_Name', 'Maximum_Hours_Daily'] },
        { type: 'ConstraintTeacherMinHoursDaily', scope: 'teacher', requiredFields: ['Teacher_Name', 'Minimum_Hours_Daily', 'Allow_Empty_Days'] },
        { type: 'ConstraintTeacherMaxDaysPerWeek', scope: 'teacher', requiredFields: ['Teacher_Name', 'Max_Days_Per_Week'] },
        { type: 'ConstraintTeacherMaxGapsPerWeek', scope: 'teacher', requiredFields: ['Teacher_Name', 'Max_Gaps'] },
        { type: 'ConstraintStudentsSetNotAvailableTimes', scope: 'students', requiredFields: ['Students', 'Number_of_Not_Available_Times', 'Not_Available_Time'] },
        { type: 'ConstraintStudentsSetMaxHoursDaily', scope: 'students', requiredFields: ['Students', 'Maximum_Hours_Daily'] },
        { type: 'ConstraintStudentsSetMaxGapsPerWeek', scope: 'students', requiredFields: ['Students', 'Max_Gaps'] },
        { type: 'ConstraintMinDaysBetweenActivities', scope: 'activities', requiredFields: ['Consecutive_If_Same_Day', 'Number_of_Activities', 'Activity_Id', 'MinDays'] },
        { type: 'ConstraintActivityPreferredStartingTime', scope: 'activity', requiredFields: ['Activity_Id', 'Preferred_Day', 'Preferred_Hour', 'Permanently_Locked'] },
        { type: 'ConstraintActivityPreferredTimeSlots', scope: 'activity', requiredFields: ['Activity_Id', 'Number_of_Preferred_Time_Slots', 'Preferred_Time_Slot'] },
        { type: 'ConstraintActivitiesSameStartingTime', scope: 'activities', requiredFields: ['Number_of_Activities', 'Activity_Id'] },
      ],
      space: [
        { type: 'ConstraintBasicCompulsorySpace', scope: 'global', requiredFields: [] },
        { type: 'ConstraintRoomNotAvailableTimes', scope: 'room', requiredFields: ['Room', 'Number_of_Not_Available_Times', 'Not_Available_Time'] },
        { type: 'ConstraintActivityPreferredRoom', scope: 'activity', requiredFields: ['Activity_Id', 'Room', 'Permanently_Locked'] },
        { type: 'ConstraintActivityPreferredRooms', scope: 'activity', requiredFields: ['Activity_Id', 'Number_of_Preferred_Rooms', 'Preferred_Room'] },
        { type: 'ConstraintSubjectPreferredRoom', scope: 'subject', requiredFields: ['Subject', 'Room'] },
        { type: 'ConstraintSubjectPreferredRooms', scope: 'subject', requiredFields: ['Subject', 'Number_of_Preferred_Rooms', 'Preferred_Room'] },
        { type: 'ConstraintActivityTagPreferredRoom', scope: 'activityTag', requiredFields: ['Activity_Tag', 'Room'] },
        { type: 'ConstraintActivityTagPreferredRooms', scope: 'activityTag', requiredFields: ['Activity_Tag', 'Number_of_Preferred_Rooms', 'Preferred_Room'] },
        { type: 'ConstraintSubjectActivityTagPreferredRoom', scope: 'subject+tag', requiredFields: ['Subject', 'Activity_Tag', 'Room'] },
        { type: 'ConstraintSubjectActivityTagPreferredRooms', scope: 'subject+tag', requiredFields: ['Subject', 'Activity_Tag', 'Number_of_Preferred_Rooms', 'Preferred_Room'] },
        { type: 'ConstraintTeacherHomeRoom', scope: 'teacher', requiredFields: ['Teacher', 'Room'] },
        { type: 'ConstraintTeacherHomeRooms', scope: 'teacher', requiredFields: ['Teacher', 'Number_of_Preferred_Rooms', 'Preferred_Room'] },
        { type: 'ConstraintStudentsSetHomeRoom', scope: 'students', requiredFields: ['Students', 'Room'] },
        { type: 'ConstraintStudentsSetHomeRooms', scope: 'students', requiredFields: ['Students', 'Number_of_Preferred_Rooms', 'Preferred_Room'] },
        { type: 'ConstraintTeacherMinGapsBetweenBuildingChanges', scope: 'teacher', requiredFields: ['Teacher', 'Min_Gaps_Between_Building_Changes'] },
        { type: 'ConstraintStudentsSetMinGapsBetweenBuildingChanges', scope: 'students', requiredFields: ['Students', 'Min_Gaps_Between_Building_Changes'] },
      ],
    },
  });
});
