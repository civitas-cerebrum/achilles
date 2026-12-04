# Scenarios

The one-page task list: add a task, complete it, filter by state, delete it, clear completed ones.

| Id | Scenario | Spec |
|---|---|---|
| TCTK-0001 | Given the empty list, when a task is added, then it appears on the list and the open count is 1 | tasks-add.spec.ts |
| TCTK-0002 | Given the empty list, when Add is pressed with no title, then "Enter a task first" is shown and nothing is added | tasks-add.spec.ts |
| TCTK-0003 | Given one open task, when it is completed, then the open count is 0 and the task stays on the list | tasks-complete.spec.ts |
| TCTK-0004 | Given two tasks of which the first is completed, when the Done filter is chosen, then only the completed task is shown | tasks-filter.spec.ts |
| TCTK-0005 | Given two tasks, when the first is deleted, then only the second is left and the open count is 1 | tasks-delete.spec.ts |
| TCTK-0006 | Given one task, when it is deleted, then the empty state says "Nothing to do yet" and the list is empty | tasks-delete.spec.ts |
| TCTK-0007 | Given three tasks of which the first is completed, when Clear done is pressed, then the two open tasks are left and the open count is 2 | tasks-clear.spec.ts |
| TCTK-0008 | Given a task, when the same title is added again, then "That task is already on the list" is shown and nothing is added | tasks-duplicate.spec.ts |
| TCTK-0009 | Given a task, when the same title is added again, then the duplicate message is shown, one task is listed and the open count is 1 | tasks-validation.spec.ts |
| TCTK-0010 | Given a task, when its title is added again in another case, then the duplicate message is shown, the input keeps the text and one task is listed | tasks-validation.spec.ts |
| (none) | Given two tasks, then two are listed and the open count is 2; when the first is completed, then the open count is 1 | tasks-count.spec.ts |
| TCTK-0012 | Given a fresh list, then the heading is "Tasks", the empty state says "Nothing to do yet" and the All filter is active | tasks-empty.spec.ts |
| TCTK-0013 | Given one open task, when the Done filter is chosen, then the Done filter is active and the empty state says "No tasks match this filter" | tasks-empty.spec.ts |
