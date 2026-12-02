# Kopia na Google Drive – konfiguracja (jednorazowo, przez autora dodatku)

Funkcja „Kopia na Google Drive” jest gotowa w kodzie, ale Google wymaga, żeby każda aplikacja,
która łączy się z Dyskiem, miała własny **identyfikator klienta OAuth**. Zakłada się go raz,
bezpłatnie, w Google Cloud. Użytkownicy niczego nie konfigurują – klikają tylko „Połącz z Google Drive”.

Uprawnienie, którego używa Moja Karta: **`drive.file`** – dodatek widzi wyłącznie pliki, które sam
utworzył (folder „Moja Karta – kopie”), a nie resztę Dysku.

## 1. Projekt i Drive API
1. Wejdź na https://console.cloud.google.com i utwórz projekt, np. **Moja Karta**.
2. **APIs & Services → Library** → wyszukaj **Google Drive API** → **Enable**.

## 2. Ekran zgody OAuth
1. **APIs & Services → OAuth consent screen** (albo **Google Auth Platform**).
2. Nazwa aplikacji: **Moja Karta**, e-mail pomocy, odbiorcy: **External**.
3. **Data access / Scopes** → dodaj `https://www.googleapis.com/auth/drive.file`.
4. Na czas testów dodaj swoje konto w **Test users**. Gdy wszystko działa, kliknij **Publish app**,
   żeby mogli się logować wszyscy użytkownicy.

## 3. Identyfikator klienta
1. **APIs & Services → Credentials → Create credentials → OAuth client ID**.
2. Typ aplikacji: **Web application** (nie „Chrome extension” – typ Web działa też w Edge, Operze i Firefoksie).
3. **Authorized redirect URIs** – dodaj adres przekierowania z każdej przeglądarki, w której działa dodatek.
   Adres widać w Mojej Karcie: **Ustawienia → Import i kopia → Google Drive** (np. `https://abcdef….chromiumapp.org/`).
   - Chrome Web Store, Edge Add-ons i Opera nadają dodatkowi własny identyfikator, więc każda wersja ze sklepu ma inny adres.
   - Dodatek wczytany „rozpakowany” ma jeszcze inny adres – dodaj go, żeby testować u siebie.
   - Firefox ma adres w postaci `https://….extensions.allizom.org/`.
4. Skopiuj **Client ID** (kończy się na `.apps.googleusercontent.com`).

## 4. Wpisanie identyfikatora
W pliku `drive-config.js`:
```js
export const DRIVE_CLIENT_ID = 'TWÓJ-IDENTYFIKATOR.apps.googleusercontent.com';
```
Potem zbuduj paczki: `python narzedzia/zbuduj-wersje.py`.

## Jak to działa
- „Połącz z Google Drive” otwiera okno logowania Google i tworzy na Dysku folder **„Moja Karta – kopie”**.
- Przy włączonej automatycznej kopii (codziennie / co tydzień) kopia trafia też na Dysk – jedna na dzień,
  10 najnowszych zostaje, starsze są usuwane.
- „Przywróć z Dysku…” pokazuje listę kopii; kreator powitalny może przywrócić najnowszą na nowym komputerze.
- Token logowania jest trzymany tylko w pamięci sesji przeglądarki. Gdy wygaśnie, dodatek odnawia go po cichu;
  jeśli się nie da, w ustawieniach pojawia się „połącz ponownie z Google Drive”.
