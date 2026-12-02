# 🖥 Moja Karta – serwer domowy

Mały kontener Dockera, który pokazuje w Mojej Karcie (przycisk 🖥 w prawym górnym rogu):

1. **stan serwera** – procesor, pamięć, zajęte miejsce, czas pracy; z DSM także model, temperaturę i stan dysków,
2. **kontenery Dockera** – co działa, a co nie, z przyciskami uruchom / zatrzymaj / restart,
3. **czy domowe usługi działają** – zielona albo czerwona kropka przy każdej,
4. **pobieranie** – postęp w Download Station albo qBittorrent i dodawanie linków z karty lub z menu prawego przycisku myszy („Wyślij do pobrania na serwer”).

Serwer to jeden plik [`server.js`](server.js) (Node.js, bez dodatkowych bibliotek) uruchamiany w oficjalnym obrazie `node:22-alpine`. Nic nie wysyła do internetu – rozmawia tylko z Twoim serwerem NAS, Dockerem i usługami, które wpiszesz.

---

## Instalacja na Synology (DSM 7.2, Container Manager)

> Container Manager działa na modelach z procesorem Intel/AMD lub ARM64 – zwykle tych z „+” w nazwie (np. DS220+, DS923+). Zainstalujesz go w **Centrum pakietów**.

**1. Folder i plik serwera**

1. Otwórz **File Station** → folder **docker** (powstaje razem z Container Managerem).
2. Utwórz w nim folder **moja-karta-serwer**, a w nim pusty folder **dane**.
3. Pobierz plik [`server.js`](https://raw.githubusercontent.com/adi82bdg/moja-karta/main/serwer/server.js) (prawy przycisk → *Zapisz link jako…*) i wgraj go do folderu **moja-karta-serwer**.

**2. Projekt w Container Managerze**

1. **Container Manager → Projekt → Utwórz**.
2. Nazwa projektu: `moja-karta-serwer`, ścieżka: `/docker/moja-karta-serwer`.
3. Źródło: **Utwórz plik docker-compose.yml** i wklej zawartość [`docker-compose.yml`](docker-compose.yml).
4. Zmień w nim swoje usługi (`SERVICES`) i nazwę (`NAZWA`). Resztę możesz zostawić.
5. **Dalej → Dalej → Gotowe**. Kontener uruchomi się sam.

**3. Klucz dostępu**

W File Station otwórz plik **docker/moja-karta-serwer/dane/klucz.txt** – to klucz dla dodatku. (Jest też w dzienniku kontenera: *Container Manager → Kontener → moja-karta-serwer → Dziennik*).

**4. Moja Karta**

**Ustawienia → Widżety → Mój serwer (Docker)**: wpisz adres `http://ADRES-NAS:8787` (np. `http://192.168.1.10:8787`) i klucz, kliknij **Połącz**. W prawym górnym rogu pojawi się 🖥.

---

## Ustawienia (w docker-compose.yml)

| Zmienna | Do czego | Przykład |
|---|---|---|
| `NAZWA` | nazwa w widżecie | `Mój NAS` |
| `VOLUMES` | dyski do pokazania: `nazwa=ścieżka`, po średniku | `volume1=/host/volume1;volume2=/host/volume2` |
| `DOCKER_CONTROL` | przyciski uruchom / zatrzymaj / restart | `tak` albo `nie` |
| `SERVICES` | usługi do sprawdzania, jedna w linii: `Nazwa=adres` | `Home Assistant=http://192.168.1.10:8123` |
| `DSM_URL`, `DSM_USER`, `DSM_PASS` | dane z DSM i Download Station | `https://192.168.1.10:5001` |
| `QBIT_URL`, `QBIT_USER`, `QBIT_PASS` | qBittorrent zamiast Download Station | `http://192.168.1.10:8080` |
| `DOWNLOADS` | gdy masz oba: `ds` albo `qbit` | `ds` |
| `TOKEN` | własny klucz zamiast losowego z `dane/klucz.txt` | |
| `PORT` | port serwera (domyślnie 8787) | |

Każdy dodatkowy dysk trzeba też podłączyć w `volumes:`, np. `- /volume2:/host/volume2:ro`.

### Dane z DSM – na co uważać

- Model, temperatura i stan dysków wymagają w DSM konta z **uprawnieniami administratora** (tak działa API Synology). Najlepiej załóż osobne konto, np. `mojakarta`, i **nie włączaj na nim weryfikacji dwuetapowej** – serwer nie umie jej obsłużyć.
- Dla samego **Download Station** wystarczy zwykłe konto z dostępem do Download Station. Stan dysków wtedy się nie pokaże, ale reszta działa.
- Bez `DSM_…` też jest dobrze: procesor, pamięć i zajęte miejsce serwer czyta sam, bez żadnego hasła.

---

## Bezpieczeństwo

- Każde zapytanie wymaga klucza. Klucz zmienisz, usuwając `dane/klucz.txt` i restartując kontener (albo ustawiając `TOKEN`).
- **Nie wystawiaj portu 8787 do internetu** (bez przekierowania portów na routerze). Dostęp spoza domu – przez VPN, np. VPN Server w DSM, Tailscale albo WireGuard.
- Dostęp do `/var/run/docker.sock` daje kontenerowi pełną kontrolę nad Dockerem. Serwer używa go tylko do listy kontenerów i – gdy `DOCKER_CONTROL: "tak"` – do uruchom / zatrzymaj / restart. Jeśli chcesz tylko podgląd, ustaw `DOCKER_CONTROL: "nie"`; jeśli nie chcesz Dockera wcale, usuń linię z `docker.sock`.
- Hasła z `docker-compose.yml` zostają na Twoim serwerze NAS. Dodatek zna tylko adres i klucz – zapisane wyłącznie na Twoim komputerze, bez synchronizacji i bez kopii zapasowych.

## Aktualizacja serwera

Podmień plik `server.js` w folderze `docker/moja-karta-serwer` na nowy i w Container Managerze kliknij przy projekcie **Akcja → Uruchom ponownie**.

## Inne systemy (bez Synology)

Działa na każdym komputerze z Dockerem (Linux, Unraid, QNAP, Raspberry Pi z 64-bitowym systemem): skopiuj `server.js` i `docker-compose.yml` do jednego folderu, popraw ścieżki w `volumes:` (np. `/:/host/root:ro` i `VOLUMES: "dysk=/host/root"`) i uruchom `docker compose up -d`.

---

## English (short)

A tiny Docker container that feeds Moja Karta's 🖥 panel with NAS status (CPU, memory, disk space; with DSM credentials also model, temperature and drive health), Docker containers (with start / stop / restart), up/down checks of your home services and Download Station or qBittorrent downloads. Put `server.js` and `docker-compose.yml` in one folder, adjust `SERVICES` and `volumes:`, run it (Synology: *Container Manager → Project → Create*), then enter `http://NAS-ADDRESS:8787` and the key from `dane/klucz.txt` under *Settings → Widgets → My server*. Don't expose port 8787 to the internet – use a VPN for remote access.
