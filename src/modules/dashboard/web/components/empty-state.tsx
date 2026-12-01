export function EmptyState({ message }: Readonly<{ message: string }>) {
	return <div className="empty">{message}</div>;
}
