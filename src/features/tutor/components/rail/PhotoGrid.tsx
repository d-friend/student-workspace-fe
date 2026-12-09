import { copy } from "@/shared/copy/copy";
import { JPEG_PREFIX } from "@/shared/lib/photo";
import styles from "./PhotoGrid.module.css";

export function PhotoGrid({ photos }: { photos: string[] }) {
  if (!photos.length) return null;
  return (
    <div className={styles.grid} data-multiple={photos.length > 1 || undefined}>
      {photos.map((photo, index) => (
        // eslint-disable-next-line @next/next/no-img-element -- local data URL
        <img key={index} src={JPEG_PREFIX + photo} alt={copy.photoChip} />
      ))}
    </div>
  );
}
