const BYTES_PER_GIB = 1024 ** 3;

export function formatGibibytes(bytes: number): string {
	return `${(bytes / BYTES_PER_GIB).toFixed(1)} GiB`;
}
