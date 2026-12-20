/*---------------------------------------------------------------------------------------------
 *  Telling "the file is not there" from a real failure in an error the desktop backend returns.
 *--------------------------------------------------------------------------------------------*/

/**
 * Whether the backend's error text says the file or folder does not exist. Rust reports the operating system's
 * own wording, so Windows says "The system cannot find the file specified" (os error 2) or "...the path specified"
 * (os error 3) where Linux and macOS say "No such file or directory".
 */
export function isNotFoundMessage(message: string): boolean {
	return /no such file|not found|ENOENT|cannot find the (file|path)|os error [23]\b/i.test(message);
}
