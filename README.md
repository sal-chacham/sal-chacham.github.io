# סל חכם

אתר להשוואת מחירי סל קניות בין רשתות השיווק: שופרסל (כולל יש בשכונה / יש חסד), רמי לוי, ויקטורי, חצי חינם, קרפור, אושר עד, טיב טעם ויוחננוף.

## איך זה עובד
- כל בוקר (05:15) GitHub Actions מריץ את `.github/workflows/daily.yml`:
  1. `collector/collect.py` מוריד את קבצי השקיפות (Stores, PriceFull, PromoFull) של כל רשת, בעזרת הספרייה הפתוחה [il-supermarket-scraper](https://pypi.org/project/il-supermarket-scraper/).
  2. `collector/geocode.py` מוצא מיקום לכל סניף חדש (OpenStreetMap), ושומר ב-`collector/geocache.json`.
  3. `collector/build.py` הופך את הקבצים לקבצי JSON קטנים ב-`site/data`.
  4. התיקייה `site/` מתפרסמת ל-GitHub Pages.
- האתר עצמו (`site/`) הוא HTML/CSS/JS בלי שרת: הסלים נשמרים בדפדפן, והחישוב (סופר אחד או פיצול לשני סניפים קרובים) נעשה בדפדפן.

## הרצה ידנית
Actions ← daily-prices ← Run workflow (אפשר לבחור רשתות מסוימות).

## בדיקה מקומית בלי אינטרנט לרשתות
```
python tests/make_fixtures.py /tmp/dumps_test     # נתונים מזויפים, רק לבדיקה
python collector/build.py --dumps /tmp/dumps_test --out site/data
python -m http.server -d site 8000
```

## ויקטורי, קרפור וחצי חינם
שלוש הרשתות האלה חוסמות שרתים מחוץ לישראל (כולל GitHub). לכן הן נאספות כל בוקר ב-04:30 על ידי Cloud Run Job ב-Google Cloud, באזור תל אביב (`gcp/`). הקבצים נשמרים בדלי (bucket), וה-workflow היומי מוריד אותם מהכתובת שבמשתנה `IL_DUMPS_URL` (Settings ← Secrets and variables ← Actions ← Variables).
התקנה חד-פעמית: ב-Cloud Shell של הפרויקט מריצים
`git clone https://github.com/sal-chacham/sal-chacham.github.io && cd sal-chacham.github.io && bash gcp/setup.sh`
