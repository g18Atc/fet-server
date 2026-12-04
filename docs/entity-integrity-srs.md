# Entity integrity requirements

- Renaming a teacher, subject, room, building, student set, or activity tag updates its live name references within the same project. References include activity fields, teacher qualifications, room buildings and virtual-room sets, and supported constraint fields.
- Matches are exact and entity-specific. Free text, historical solver runs, and other projects retain their original values.
- Updating a split subactivity's duration or deleting it updates every remaining sibling's total to the sum of its group's durations. An unsplit activity's total equals its own duration.
- A failure during either operation leaves the original values intact.
- The Scrum gate requires passing CI and peer approval, with SRS, SDD, and OpenAPI documentation available for the Thursday 17:00 review.
