# Logowanie i role

## 1. Wlacz Firebase Authentication

W Firebase Console:

1. Wejdz w `Build > Authentication`.
2. Kliknij `Get started`, jesli Auth nie jest jeszcze wlaczone.
3. Wejdz w `Sign-in method`.
4. Wlacz provider `Email/Password`.

## 2. Utworz konto

Wejdz do aplikacji i utworz konto przez formularz logowania.

Zwykly uzytkownik moze:

- zalogowac sie,
- czytac wyniki,
- widziec statystyki,
- generowac zestawy na podstawie danych z Firestore.

## 3. Nadaj admina

Po utworzeniu konta uruchom lokalnie:

```bash
npm run admin:set -- twoj-email@example.com
```

Skrypt znajdzie uzytkownika w Firebase Auth i utworzy dokument:

```text
admins/{uid}
```

Tylko taki uzytkownik widzi panel admina i moze zapisywac nowe losowania.

## 4. Reguly Firestore

Aktualne reguly robia trzy rzeczy:

- wymagaja logowania do odczytu danych,
- pozwalaja pisac do `draws`, `stats/current` i `generatedSets/current` tylko adminowi,
- blokuja wszystkie pozostale kolekcje.

## 5. Automatyczna aktualizacja wynikow

Docelowo najlepszy wariant to:

```text
Cloud Scheduler -> Cloud Function -> pobranie nowego wyniku -> zapis draws -> przeliczenie stats/generatedSets
```

Wazne: do pelnej automatyzacji potrzebne jest stabilne zrodlo wynikow. Strona LOTTO moze blokowac zwykle skrypty przez Cloudflare, wiec funkcja powinna korzystac z oficjalnego lub stabilnego API, jesli je potwierdzimy, albo z kontrolowanego importu admina.
