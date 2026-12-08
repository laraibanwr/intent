interface PlayerLoadingOverlayProps {
  thumbnailUrl?: string;
}

export function PlayerLoadingOverlay({ thumbnailUrl }: PlayerLoadingOverlayProps) {
  return (
    <div className="pointer-events-none absolute inset-0">
      {thumbnailUrl && (
        <img
          src={thumbnailUrl}
          alt=""
          className="absolute inset-0 h-full w-full bg-black object-cover"
        />
      )}
      <div
        role="status"
        aria-label="Buffering video"
        className="absolute inset-0 grid place-items-center bg-black/35 backdrop-blur-md"
      >
        <span className="h-14 w-14 animate-spin rounded-full border-[3px] border-white/25 border-t-zinc-100" />
      </div>
    </div>
  );
}
