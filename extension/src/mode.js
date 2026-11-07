// Which of the two extensions this is. The only file (with manifest.json)
// that differs between JobApplier and JobBoardApplier.
//   'external': employer career sites; may sign up / sign in with the default password.
//   'boards':   job portals in the person's signed-in accounts (LinkedIn, Indeed, ...)
//               and listing sites; employer links go to the queue for 'external'.
export const MODE = 'boards';
