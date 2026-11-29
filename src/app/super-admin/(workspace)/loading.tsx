import styles from '../platform.module.css';

export default function Loading() {
  return <section className={styles.card} role="status">Loading platform records…</section>;
}
