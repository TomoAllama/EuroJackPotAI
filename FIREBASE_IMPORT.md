# Import wynikow Eurojackpot do Firestore

Ten projekt ma przygotowany importer CSV dla wynikow z ostatnich 5 lat. Importer zapisuje dane do:

- `draws/{YYYY-MM-DD}` - pojedyncze losowania,
- `stats/current` - hot/cold numbers, czestotliwosci, overdue, pary i zakres sum,
- `generatedSets/current` - zestawy wygenerowane po imporcie.

## 1. Przygotuj Firestore

W Firebase Console:

1. Otworz projekt `eurojackpot-ai-56866`.
2. Wejdz w `Build > Firestore Database`.
3. Utworz baze danych, jesli jeszcze jej nie ma.
4. Na start mozesz wybrac lokalizacje bliska Europie, np. `eur3`.

## 2. Pobierz klucz administracyjny

Importer uzywa Firebase Admin SDK, wiec potrzebuje lokalnego klucza serwisowego.

1. Firebase Console > `Project settings`.
2. Zakladka `Service accounts`.
3. Kliknij `Generate new private key`.
4. Zapisz pobrany plik jako:

```text
serviceAccountKey.json
```

w glownym katalogu projektu.

Ten plik jest dodany do `.gitignore`. Nie wrzucaj go do repozytorium ani do frontendu.

## 3. Uzupelnij CSV

Plik:

```text
data/eurojackpot-last-5-years.csv
```

ma format:

```csv
date,drawNumber,n1,n2,n3,n4,n5,e1,e2,jackpot
2026-06-23,680,24,27,43,48,50,4,12,
```

Wymagane pola:

- `date` - `YYYY-MM-DD` albo `DD.MM.YYYY`,
- `n1`-`n5` - glowne liczby `1-50`,
- `e1`-`e2` - euro liczby `1-12`.

`drawNumber` i `jackpot` sa opcjonalne.

## 4. Zainstaluj zaleznosci

```bash
npm install
```

## 5. Sprawdz CSV bez zapisu

```bash
npm run import:draws:dry
```

## 6. Wyslij dane do Firestore

```bash
npm run import:draws
```

Domyslnie importer bierze ostatnie 5 lat od dnia uruchomienia. Mozesz podac inny zakres:

```bash
node scripts/import-eurojackpot-draws.mjs data/eurojackpot-last-5-years.csv --from=2021-06-24
```

albo:

```bash
node scripts/import-eurojackpot-draws.mjs data/eurojackpot-last-5-years.csv --years=3
```

## Zrodlo danych

Do uzupelnienia CSV uzywaj publicznego archiwum wynikow, np. strony LOTTO z wynikami Eurojackpot:

```text
https://www.lotto.pl/eurojackpot/wyniki-i-wygrane
```

Strona pokazuje aktualne wyniki i przycisk `Wiecej wynikow`. Dla pelnej automatyzacji nastepnym krokiem jest osobny scraper lub Cloud Function, ktora bedzie cyklicznie pobierac najnowsze losowanie po wtorkowym/piatkowym losowaniu.
