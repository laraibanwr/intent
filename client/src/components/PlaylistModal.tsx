import { Check, Plus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  addVideoToPlaylist,
  createPlaylist,
  getPlaylists,
  getPlaylistsContainingVideo,
  removeVideoFromPlaylist,
} from '../db/repository';
import type { PlaylistRecord, VideoSummary } from '../types/intent';

interface PlaylistModalProps {
  video: VideoSummary;
  isOpen: boolean;
  onClose: () => void;
}

export function PlaylistModal({ video, isOpen, onClose }: PlaylistModalProps) {
  const [playlists, setPlaylists] = useState<PlaylistRecord[]>([]);
  const [memberIds, setMemberIds] = useState<Set<string>>(new Set());
  const [newName, setNewName] = useState('');
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    void Promise.all([
      getPlaylists(),
      getPlaylistsContainingVideo(video.id),
    ]).then(([allPlaylists, containing]) => {
      if (cancelled) {
        return;
      }
      setPlaylists(allPlaylists);
      setMemberIds(new Set(containing));
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, video.id]);

  if (!isOpen) {
    return null;
  }

  const handleTogglePlaylist = async (playlistId: string): Promise<void> => {
    const isMember = memberIds.has(playlistId);
    const next = new Set(memberIds);
    if (isMember) {
      next.delete(playlistId);
      setMemberIds(next);
      await removeVideoFromPlaylist(playlistId, video.id);
    } else {
      next.add(playlistId);
      setMemberIds(next);
      await addVideoToPlaylist(playlistId, video);
    }
  };

  const handleCreate = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed || creating) {
      return;
    }
    setCreating(true);
    try {
      const created = await createPlaylist(trimmed);
      await addVideoToPlaylist(created.id, video);
      setPlaylists((prev) => [...prev, created]);
      setMemberIds((prev) => new Set([...prev, created.id]));
      setNewName('');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Save to playlist"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 backdrop-blur-sm sm:items-center sm:p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-t-3xl border border-zinc-200 bg-white p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] shadow-2xl dark:border-zinc-800 dark:bg-zinc-950 sm:rounded-3xl sm:pb-5"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            Save to Playlist
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-full p-1.5 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-60 space-y-1.5 overflow-y-auto pr-1">
          {loading ? (
            <p className="py-6 text-center text-sm text-zinc-500">
              Loading playlists...
            </p>
          ) : (
            playlists.map((playlist) => {
              const checked = memberIds.has(playlist.id);
              return (
                <button
                  key={playlist.id}
                  type="button"
                  onClick={() => void handleTogglePlaylist(playlist.id)}
                  className="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-sm transition hover:bg-zinc-100 dark:hover:bg-zinc-900"
                >
                  <span className="truncate font-medium text-zinc-800 dark:text-zinc-200">
                    {playlist.name}
                  </span>
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border transition ${
                      checked
                        ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                        : 'border-zinc-300 dark:border-zinc-700'
                    }`}
                  >
                    {checked && <Check className="h-3.5 w-3.5" />}
                  </span>
                </button>
              );
            })
          )}
        </div>

        <form
          onSubmit={(e) => void handleCreate(e)}
          className="mt-4 flex items-center gap-2 border-t border-zinc-200 pt-4 dark:border-zinc-800"
        >
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New playlist name..."
            maxLength={60}
            className="min-w-0 flex-1 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-600"
          />
          <button
            type="submit"
            disabled={!newName.trim() || creating}
            className="flex shrink-0 items-center gap-1 rounded-xl bg-zinc-900 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
          >
            <Plus className="h-4 w-4" />
            <span>Create</span>
          </button>
        </form>
      </div>
    </div>
  );
}
