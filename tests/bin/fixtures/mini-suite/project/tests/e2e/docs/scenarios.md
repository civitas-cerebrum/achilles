# Scenarios

The one-page task list: add a task, complete it, filter by state, delete it, clear completed ones.

| Id | Scenario | Spec |
|---|---|---|
| TCTK-0001 | Given the empty list, when a task is added, then it appears on the list and the open count is 1 | tasks-add.spec.ts |
| TCTK-0002 | Given the empty list, when Add is pressed with no title, then "Enter a task first" is shown and nothing is added | tasks-add.spec.ts |
| TCTK-0003 | Given one open task, when it is completed, then the open count is 0 and the task stays on the list | tasks-complete.spec.ts |
| TCTK-0004 | Given two tasks of which the first is completed, when the Done filter is chosen, then only the completed task is shown | tasks-filter.spec.ts |
