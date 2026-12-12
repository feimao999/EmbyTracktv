import { useState } from 'react';
import { Eye, EyeOff, Layers } from 'lucide-react';
import { api, LibraryInfo } from '../api';

interface LibraryFilterBarProps {
  libraries: LibraryInfo[];
  onChanged: () => void;
}

export function LibraryFilterBar({ libraries, onChanged }: LibraryFilterBarProps) {
  const [busyId, setBusyId] = useState<number | null>(null);

  if (!libraries || libraries.length === 0) return null;

  const uniqueServerCount = new Set(libraries.map((l) => l.serverId)).size;

  const toggleVisibility = async (lib: LibraryInfo) => {
    if (!lib.serverId || busyId !== null) return;
    setBusyId(lib.id);
    try {
      await api.updateLibrary(lib.serverId, lib.id, { isVisible: !lib.isVisible });
      onChanged();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="lib-filter-bar" role="region" aria-label="媒体库显示筛选">
      <span className="lib-filter-label">
        <Layers size={15} />
        显示媒体库
      </span>
      {libraries.map((lib) => (
        <button
          key={lib.id}
          type="button"
          className="lib-pill"
          aria-pressed={lib.isVisible}
          disabled={busyId === lib.id}
          onClick={() => void toggleVisibility(lib)}
          title={lib.isVisible ? '点击隐藏该媒体库（不删除已同步数据）' : '点击重新显示该媒体库'}
        >
          {lib.isVisible ? <Eye size={13} /> : <EyeOff size={13} />}
          {uniqueServerCount > 1 && lib.serverName ? (
            <span className="lib-server-tag">{lib.serverName} ·</span>
          ) : null}
          <span>{lib.name}</span>
        </button>
      ))}
    </div>
  );
}
