// Public OAuth client IDs (not secrets: they identify the app to Google).
// Filled in during Phase 0 setup in Google Cloud Console.
export const GOOGLE_WEB_CLIENT_ID = 'TO_BE_SET.apps.googleusercontent.com';

// Only the non-sensitive per-file scope: the app sees just the files it created.
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

// Root folder shared by the phone app and the website.
export const ROOT_FOLDER = 'OBD Lab';
