import type { PublicUser } from "@connections/shared";
import { logout } from "../api";
import { Calendar } from "./Calendar";
import { MyGames } from "./MyGames";
import styles from "./HomePage.module.css";

type Props = {
  user: PublicUser;
  onLogout: () => void;
};

export function HomePage({ user, onLogout }: Props) {
  async function doLogout() {
    await logout();
    onLogout();
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <h1>Connections</h1>
        <div className={styles.userBox}>
          <span className={styles.handle}>@{user.handle}</span>
          <button className={styles.linkBtn} onClick={doLogout}>
            log out
          </button>
        </div>
      </header>
      <MyGames />
      <Calendar />
    </main>
  );
}
