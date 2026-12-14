"""Small fake chain files in the real XML layouts, to test the build and the site locally.
NOT real prices. Usage: python tests/make_fixtures.py /tmp/dumps_test"""
import os, random, sys
random.seed(7)
out = sys.argv[1]
PRODUCTS = [("7290000000011","חלב 3% בקרטון","תנובה",1,"ליטר",6.9),("7290000000028","ביצים L 12 יח'","",12,"יחידה",13.9),
 ("7290000000035","לחם אחיד פרוס","אנג'ל",750,"גרם",9.4),("7290000000042","גבינה לבנה 5%","תנובה",250,"גרם",5.6),
 ("7290000000059","קוטג' 5%","תנובה",250,"גרם",5.9),("7290000000066","אורז בסמטי","סוגת",1,"קילוגרם",12.9),
 ("7290000000073","שמן קנולה","עץ הזית",1,"ליטר",11.9),("7290000000080","קפה נמס עלית","עלית",200,"גרם",29.9),
 ("7290000000097","במבה","אסם",80,"גרם",4.9),("7290000000103","נייר טואלט 32 גלילים","לילי",32,"יחידה",39.9),
 ("7290000000110","פסטה ספגטי","אסם",500,"גרם",5.5),("7290000000127","קולה 1.5 ליטר","קוקה קולה",1.5,"ליטר",7.9),
 ("7290000000134","טחינה גולמית","הנסיך",500,"גרם",14.9),("7290000000141","חזה עוף טרי","עוף טוב",1,"קילוגרם",39.9),
 ("7290000000158","יוגורט דנונה","שטראוס",200,"גרם",3.9),("7290000000165","שוקולד פרה","עלית",100,"גרם",6.5)]
CHAINS = {"Shufersal":("7290027600007","shuf"),"RamiLevy":("7290058140886","cer"),"VictoryNewSource":("7290696200003","cer"),
 "Osherad":("7290103152017","cer"),"YaynotBitanAndCarrefour":("7290055700007","cer")}
CITIES=[("תל אביב",["דיזנגוף 50","אבן גבירול 100"]),("רמת גן","ביאליק 20".split("|")),("חיפה",["הנמל 10"])]
def w(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True); open(path,"w",encoding="utf-8").write(text)
for folder,(cid,style) in CHAINS.items():
    stores=[]; sid=0
    for city,addrs in CITIES:
        for a in addrs:
            sid+=1; sub = "יש חסד" if folder=="Shufersal" and sid==2 else "שופרסל דיל"
            stores.append((sid,city,a,sub))
    if style=="shuf":
        rows="".join(f"<STORE><CHAINID>{cid}</CHAINID><SUBCHAINNAME>{s[3]}</SUBCHAINNAME><STOREID>{s[0]}</STOREID><STORENAME>{s[1]} {s[0]}</STORENAME><ADDRESS>{s[2]}</ADDRESS><CITY>{s[1]}</CITY></STORE>" for s in stores)
        w(f"{out}/{folder}/Stores{cid}-000-202612140300.xml", f'<?xml version="1.0" encoding="UTF-8"?><asx:abap xmlns:asx="http://www.sap.com/abapxml"><asx:values><STORES>{rows}</STORES></asx:values></asx:abap>')
    else:
        rows="".join(f"<Store><StoreId>{s[0]:03d}</StoreId><StoreName>{s[1]} {s[0]}</StoreName><Address>{s[2]}</Address><City>{s[1]}</City></Store>" for s in stores)
        w(f"{out}/{folder}/Stores{cid}-202612140300.xml", f'<?xml version="1.0" encoding="UTF-8"?><Root><ChainId>{cid}</ChainId><SubChains><SubChain><SubChainName>ראשי</SubChainName><Stores>{rows}</Stores></SubChain></SubChains></Root>')
    for s in stores:
        f=random.uniform(.9,1.12); items=""
        for code,name,brand,q,u,price in PRODUCTS:
            if random.random()<.08: continue
            items+=f"<Item><PriceUpdateDate>2026-12-13 10:00</PriceUpdateDate><ItemCode>{code}</ItemCode><ItemType>1</ItemType><ItemName>{name}</ItemName><ManufacturerName>{brand}</ManufacturerName><Quantity>{q}</Quantity><UnitQty>{u}</UnitQty><bIsWeighted>0</bIsWeighted><ItemPrice>{price*f:.2f}</ItemPrice></Item>"
        items+=f"<Item><ItemCode>123</ItemCode><ItemType>0</ItemType><ItemName>עגבניות</ItemName><Quantity>1</Quantity><UnitQty>קילוגרם</UnitQty><ItemPrice>{6.9*f:.2f}</ItemPrice></Item>"
        w(f"{out}/{folder}/PriceFull{cid}-{s[0]:03d}-202612140300.xml", f'<?xml version="1.0" encoding="UTF-8"?><Root><ChainId>{cid}</ChainId><StoreId>{s[0]}</StoreId><Items>{items}</Items></Root>')
        promos=f"""<Promotion><PromotionId>{s[0]}01</PromotionId><PromotionDescription>2 יח' ב-22 אורז בסמטי</PromotionDescription><PromotionEndDate>2026-12-31</PromotionEndDate><MinQty>2</MinQty><DiscountedPrice>22</DiscountedPrice><Clubs><ClubId>0</ClubId></Clubs><PromotionItems><Item><ItemCode>7290000000066</ItemCode><ItemType>1</ItemType></Item></PromotionItems></Promotion>
<Promotion><PromotionId>{s[0]}02</PromotionId><PromotionDescription>במבה 1+1</PromotionDescription><PromotionEndDate>2026-12-31</PromotionEndDate><MinQty>2</MinQty><Clubs><ClubId>0</ClubId></Clubs><PromotionItems><Item><ItemCode>7290000000097</ItemCode><ItemType>1</ItemType></Item></PromotionItems></Promotion>
<Promotion><PromotionId>{s[0]}03</PromotionId><PromotionDescription>קפה עלית במחיר מיוחד לחברי מועדון</PromotionDescription><PromotionEndDate>2026-12-31</PromotionEndDate><MinQty>1</MinQty><DiscountedPrice>21.9</DiscountedPrice><Clubs><ClubId>1</ClubId></Clubs><PromotionItems><Item><ItemCode>7290000000080</ItemCode><ItemType>1</ItemType></Item></PromotionItems></Promotion>
<Promotion><PromotionId>old</PromotionId><PromotionDescription>פג תוקף</PromotionDescription><PromotionEndDate>2025-01-01</PromotionEndDate><MinQty>1</MinQty><DiscountedPrice>1</DiscountedPrice><PromotionItems><Item><ItemCode>7290000000011</ItemCode></Item></PromotionItems></Promotion>"""
        promos+=f"""<Promotion><PromotionID>000{s[0]}09</PromotionID><PromotionDescription>קוטג' 3 ב 15-</PromotionDescription><PromotionStartDateTime>2021-07-01T00:00:00.000</PromotionStartDateTime><PromotionEndDateTime>2030-12-31T13:30:00.000</PromotionEndDateTime><ClubID>0 - כלל הלקוחות</ClubID><AdditionalIsCoupon>0</AdditionalIsCoupon><Groups><Group><GroupID>1</GroupID><MinPurchaseAmount>0.00</MinPurchaseAmount><PromotionItems><PromotionItem><ItemCode>7290000000059</ItemCode><ItemType>1</ItemType><RewardType>10</RewardType><MinQty>3</MinQty><DiscountRate>14.53</DiscountRate><DiscountedPrice>15.00</DiscountedPrice><DiscountedPricePerMida>5.00</DiscountedPricePerMida></PromotionItem></PromotionItems></Group></Groups></Promotion>"""
        if folder=="RamiLevy": promos=promos.replace("2 יח' ב-22","3 ב-30").replace("<MinQty>2</MinQty><DiscountedPrice>22","<MinQty>3</MinQty><DiscountedPrice>30")
        w(f"{out}/{folder}/PromoFull{cid}-{s[0]:03d}-202612140300.xml", f'<?xml version="1.0" encoding="UTF-8"?><Root><Promotions>{promos}</Promotions></Root>')
print("fixtures in", out)
