import type { TrashFolder, Workspace } from "../../api/snapshot-types";
import { Card, CardGrid, CardList, CardTop, Fact, Facts } from "../../components/card";
import { EmptyState } from "../../components/empty-state";
import { Panel } from "../../components/panel";
import { CodeBlock } from "../../components/text-block";
import { formatGibibytes } from "../../format/bytes";

function DiskCard({ disk }: Readonly<{ disk: Workspace["disk"] }>) {
	const usedBytes = disk.totalBytes - disk.freeBytes;
	const usedPercent = Math.round((usedBytes / disk.totalBytes) * 100);
	const usage = `${formatGibibytes(usedBytes)} / ${formatGibibytes(disk.totalBytes)}（${String(usedPercent)}%）`;

	return (
		<Card>
			<CardTop title="ディスク" />
			<Facts>
				<Fact label="使用">{usage}</Fact>
				<Fact label="空き">{formatGibibytes(disk.freeBytes)}</Fact>
			</Facts>
		</Card>
	);
}

function TrashFolderRow({ folder }: Readonly<{ folder: TrashFolder }>) {
	return (
		<details>
			<summary className="schedule-row">
				<span>
					<b>{folder.date}</b> <span className="mono">{`${String(folder.entries.length)}件`}</span>
				</span>
				<span className="sublabel">{`${folder.deleteOn} に削除`}</span>
			</summary>
			<div className="details-body">
				<CodeBlock text={folder.entries.join("\n")} />
			</div>
		</details>
	);
}

export function WorkspacePanel({ workspace }: Readonly<{ workspace: Workspace }>) {
	const { trash } = workspace;

	return (
		<Panel title="ワークスペース" wide>
			<CardGrid>
				<DiskCard disk={workspace.disk} />

				<Card>
					<CardTop title={`ゴミ箱（${String(trash.length)}日分）`} />
					{trash.length === 0 ? <EmptyState message="ゴミ箱は空です" /> : null}
					<CardList>
						{trash.map((folder) => (
							<TrashFolderRow key={folder.date} folder={folder} />
						))}
					</CardList>
				</Card>
			</CardGrid>
		</Panel>
	);
}
