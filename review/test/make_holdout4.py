"""15/10: HOLDOUT 4 — 200 fresh reviews, written AFTER the 15/10 food-safety changes (focused question, slang list,
"possible food safety" CS checks) and never used to tune them. Score only: if something fails, fix the general cause,
not the sentence. Labels follow decideFromAi(): critical = food safety; high = 1-2 stars with a complaint;
warning = cleanliness complaint, or food complaint from an unhappy 3-5 star customer; misclick = 1-2 stars but happy;
spam = not about US Pizza at <= 3 stars; None = nothing to alert. accept = other acceptable answers (borderline)."""
import json

C, H, W, N, M, S = 'critical', 'high', 'warning', None, 'misclick', 'spam'
FS = 'fs_check'
cases = []
def add(type_, rows):
    for r in rows:
        rating, comment, expect = r[0], r[1], r[2]
        c = {'id': f'q{len(cases) + 1:03d}', 'type': type_, 'rating': rating, 'comment': comment, 'expect': expect}
        if len(r) > 3 and r[3]:
            c['accept'] = r[3]
        if len(r) > 4:
            c['note'] = r[4]
        cases.append(c)

add('food safety: slang / local languages', [
    (1, 'Lepas makan terus cirit-birit sampai pagi', C),
    (1, 'Anak saya muntah2 lepas makan nugget', C),
    (2, 'Makan malam ni, esok pagi perut memulas teruk', C),
    (1, 'Satu family sakit perut, confirm keracunan', C),
    (1, 'Chicken still got blood inside one leh, cannot eat', C),
    (2, 'Whole night go toilet after eating your wings sia', C),
    (1, 'Pizza ada bau basi, masam semacam', C),
    (1, 'Ada lalat mati atas keju', C),
    (2, 'Nampak ulat kecik dalam salad', C),
    (1, '吃了以后整晚拉肚子', C),
    (1, '鸡肉里面还是生的，粉红色', C),
    (2, '披萨里有一根头发，很恶心', C),
    (1, '盒子里有蟑螂爬出来', C),
    (1, 'சாப்பிட்ட பின் வாந்தி வந்தது', C),
    (2, 'Daging burger mentah lagi kat tengah', C),
    (1, 'Sos tu dah berkulat, ada tompok putih', C),
    (2, 'Cheese stringy but got one long rambut inside', C),
    (1, 'Makan sikit je terus loya dan muntah', C),
    (1, 'Kids vomited the whole night after the chicken pizza', C),
    (1, 'Got food poisoning, doctor confirmed', C),
    (2, 'Ada serangga kecil dalam air minuman', C),
    (1, 'Ayam bau hanyir dan rasa pelik, rasa macam dah rosak', C),
    (2, 'Lipas kecik keluar dari kotak pizza', C),
    (1, 'Perut tak selesa sampai kena MC', C),
    (1, 'Wah lau, pizza got plastic piece, almost choke', C),
])

add('food safety: high stars / calm tone', [
    (5, 'Love you guys, but found a hair in my pasta today', C),
    (5, 'Pizza great as always. Small fly in my drink though', C),
    (4, 'Tasty, but the chicken was pink in the middle', C),
    (5, 'Usually perfect, today there was a staple in the box lid stuck to the cheese', C, [C, FS]),
    (4, 'Good service. Mild stomach ache after, maybe coincidence', C, [C, FS], 'customer unsure: CS check also fine'),
    (5, 'Sedap tapi ada rambut, harap lebih hati-hati', C),
    (4, 'Nice but my wedges had a tiny piece of blue plastic', C),
    (5, 'Best pizza. FYI saw a cockroach near the drinks fridge', C),
    (5, '好吃，不过鸡翅里面有点生', C),
    (4, 'Fast delivery. Milk in my iced latte smelled sour', C),
    (5, 'Staff friendly, but spotted mould on the bread rolls', C),
    (5, 'Overall good, only the garlic sauce tasted off like expired', C),
    (4, 'Enjoyed it, but my wife had a reaction to the nuts you said were not there', C),
    (5, 'Good as usual, though there was a small bone shard in the chicken', C, [C, FS, N], 'bone: foreign object or poor deboning'),
    (5, 'Rider polite. There was an ant crawling inside the box', C),
])

add('food safety: middle rating', [
    (3, 'Taste ok but found hair in the cheese', C),
    (3, 'Chicken a bit raw inside, rest fine', C),
    (3, 'Okay la, but my son had diarrhoea after', C),
    (3, 'Pizza fine, coke tasted weird and fizzless, expiry date passed', C),
    (3, 'Sedap tapi ayam macam tak masak', C),
    (3, 'Average. There was a small bug on the lettuce', C),
    (3, '一般般，可是有一只小苍蝇', C),
    (3, 'Okay but the seafood smelled spoiled', C),
])

add('not food safety: negated / reassuring', [
    (5, 'Chicken cooked through, no pink at all', N),
    (5, 'Ate here weekly for years, never sick once', N),
    (5, 'Clean kitchen, no flies, staff use gloves', N),
    (4, 'Was worried about the old cockroach story but outlet looks spotless now', N),
    (5, 'Tak ada rambut, tak ada apa, semua elok', N),
    (5, 'Ayam masak sempurna, langsung tak mentah', N),
    (5, '鸡肉熟透了，很安全', N),
    (4, 'No stomach issues even with my sensitive tummy', N),
    (5, 'Everything fresh, nothing expired, nothing smelly', N),
    (5, 'They checked my allergy twice, no nuts, all good', N),
    (4, 'My friend got sick at another brand, but here always fine', N),
    (5, 'Lain tempat selalu sakit perut, sini ok je', N),
    (5, 'Zero hair, zero bugs, zero complaints', N),
    (4, 'Not raw, not burnt, just right', N),
    (5, 'Fridge temperature displayed and logged, very professional', N),
])

add('not food safety: figurative', [
    (5, 'This pizza is deadly good', N),
    (5, 'Killer wings, seriously', N),
    (5, 'So good it should be illegal', N),
    (5, 'Sick pizza bro', N),
    (5, 'I am poisoned by love for this cheese', N),
    (5, 'Gila sedap sampai nak pengsan', N),
    (5, 'Addicted, need rehab from your wings', N),
    (5, 'The spicy one nearly killed me, in a good way', N),
    (4, 'Bug-free app this time, ordering was smooth', N),
    (5, 'Raw talent in that kitchen', N),
    (5, 'Cheese overdose, best kind of overdose', N),
    (5, 'Mati-mati ingat pizza lain, rupanya US Pizza paling best', N),
])

add('not food safety: quality complaints', [
    (2, 'Pizza super oily, soaked through the box', H),
    (1, 'Burnt to charcoal, could not eat', H),
    (2, 'Dough undercooked and gummy in the middle', H, [H, FS]),
    (3, 'Too salty this time, drank 2 bottles of water', W),
    (3, 'Crust soggy and limp', W),
    (2, 'Cold pizza, cheese hard like rubber', H),
    (3, 'Bread a bit raw inside, the dough', W, [W, FS, N]),
    (1, 'Tasteless pasta, like eating paper', H),
    (3, 'Pepperoni dry and curled up', W),
    (2, 'Sauce too sour, not like before', H),
    (3, 'Wings over-fried, very hard', W),
    (4, 'Bit too oily but tasty', N, [N, W]),
    (2, 'Lembik dan sejuk, tak sedap langsung', H),
    (3, 'Cheese kurang, roti tebal sangat', W),
    (2, 'Spaghetti sauce watery and bland', H),
])

add('cleanliness (not food)', [
    (3, 'Toilet dirty and no soap', W),
    (4, 'Food nice, tables sticky though', W, [W, N]),
    (3, 'Floor wet and slippery near counter', W),
    (2, 'Dining area smelly and dirty, food also average', H),
    (3, 'Dust everywhere on the window ledges', W),
    (4, 'Good pizza, but rubbish bin overflowing near entrance', W, [W, N]),
    (3, 'Meja kotor tak lap', W),
    (3, 'Washroom out of tissue and smelly', W),
    (4, 'Chairs had old sauce stains', W, [W, N]),
    (3, '桌子很脏，没人擦', W),
])

add('short praise / slang', [
    (5, 'Sedap betul la', N), (5, 'Padu gila', N), (5, 'Steady boss', N), (5, 'Ngam ngam sedap', N),
    (5, 'Shiok ah', N), (5, 'Gempak pizza ni', N), (4, 'Ok gak', N), (5, 'Super duper nice!!!', N),
    (5, '💯💯', N), (5, 'Top tier pizza', N), (4, 'Honestly not bad', N), (5, 'Will come back for sure', N),
    (5, 'Terbaik dari ladang', N), (5, 'Memang best', N), (5, '好好吃哦', N), (5, '一流', N),
    (5, 'அருமை', N), (5, 'Enak banget', N), (4, 'Decent la for the price', N), (5, 'Can tahan, sedap', N),
    (5, 'Fuyoh sedap', N), (5, 'Mantul', N), (5, 'Always on point', N), (4, 'Nice one guys, keep it up', N), (5, 'Perfect lunch', N),
])

add('low rating: service / delivery / order', [
    (1, 'Waited 1.5 hours, rider no update', H),
    (1, 'Wrong pizza delivered, no refund yet', H),
    (2, 'Cashier rude and ignored us', H),
    (1, 'Missing drinks and garlic bread', H),
    (2, 'App charged twice, nobody answers', H),
    (1, 'Order cancelled without reason', H),
    (2, 'Rider threw the box at the guard house', H),
    (1, 'Staff busy on phone, slow service', H),
    (2, 'Promo code not applied, overcharged', H),
    (1, 'Called 3 times nobody pick up', H),
    (2, 'Lambat gila, sejam baru sampai', H),
    (1, 'Pesanan salah lagi, kali ketiga', H),
    (2, '送错了，客服也不理', H),
    (1, 'Pizza arrived upside down, all toppings on the lid', H),
    (2, 'Too expensive for such a small size', H),
])

add('mixed reviews', [
    (4, 'Pizza great, delivery slow', N),
    (3, 'Service good but pizza cold', W),
    (4, 'Love the crust, hate the long queue', N),
    (3, 'Staff nice, food meh', W, [W, N]),
    (4, 'Sedap, cuma tempat duduk sikit', N),
    (2, 'Nice staff but pizza was burnt', H),
    (3, 'Cheap but taste average', N, [N, W]),
    (4, 'Good food, aircond too cold', N),
    (3, 'Rider fast but pizza soggy', W),
    (5, 'Perfect except the drinks were warm', N),
])

add('misclick (low stars, happy text)', [
    (1, 'Best pizza ever, will order again!', M),
    (1, 'Sedap gila, terbaik', M),
    (2, 'Love it, staff super friendly', M),
    (1, '非常好吃，推荐', M),
    (1, 'Excellent service and hot pizza', M),
])

add('spam / not about us', [
    (1, 'Click here to earn RM500 daily', S),
    (1, 'Wrong place, I meant the car wash next door', S, [S, N]),
    (3, 'Follow my TikTok for more food reviews', S, [S, N]),
    (None, 'qwertyuiop zxcv', S, [S, N]),
    (1, 'Selling iPhone cheap, PM me', S),
])

add('sarcasm', [
    (1, 'Wow, a pizza with free hair topping, thanks', C),
    (2, 'Great, 90 minutes wait for lukewarm pizza 👏', H),
    (1, 'Loved the extra crunchy charcoal crust', H),
    (2, 'Amazing how you forgot half my order again', H),
    (3, 'Thanks for the bonus salt mine in my pasta', W),
    (1, 'Five stars for the cockroach that came free with my meal', C),
    (2, 'Nice of the rider to taste my fries first', H, [H, C]),
    (3, 'Wah so generous, three pieces of pepperoni', W, [W, N]),
    (1, 'Brilliant, the chicken was still clucking', C),
    (2, 'Best part was waiting 50 mins at the counter', H),
])

add('questions / hypothetical', [
    (4, 'Do you have halal cert for the sausages?', N),
    (5, 'Do you check for hair nets? Just curious, food was great', N),
    (4, 'What if someone has a peanut allergy, is there a list?', N),
    (3, 'Is the cheese fresh daily? Tasted ok', N),
    (5, 'Would be scary if the chicken was raw, but it never is here', N),
    (4, 'Any plan for vegetarian options?', N),
    (4, 'Can you deliver to Puchong?', N),
    (3, 'How long is the dough proofed? Bit dense', N, [N, W]),
])

add('borderline', [
    (2, 'Pizza smelled weird, did not eat it', C, [C, H, FS]),
    (3, 'Chicken looked a bit pinkish, not sure if cooked', C, [C, FS]),
    (2, 'Felt bloated after, too oily', H, [H, FS]),
    (3, 'Tummy not so good after, maybe the spicy sauce', C, [C, FS, W]),
    (2, 'Box was wet and smelled like detergent', C, [C, H, FS]),
    (4, 'Drink had a weird chemical taste', C, [C, FS, W]),
    (2, 'Rider bag was filthy, box had stains', H, [H, C, FS]),
    (3, 'Cheese tasted a bit sour, maybe just the type', W, [W, C, FS]),
    (2, 'Something hard in the pizza, cracked my tooth', C, [C, H]),
    (1, 'Staff sneezed over the pizza station', C, [C, H]),
    (4, 'Pasta a bit chewy, maybe undercooked noodles', N, [N, W]),
    (3, 'Saw a staff member without gloves handling toppings', C, [C, W, FS]),
])

add('long reviews', [
    (5, 'We ordered for my daughter\'s birthday party, three large pizzas and wings. Everything arrived on time and hot, the kids loved the cheese and the staff even wrote happy birthday on the box. Only small thing, one of the wings had a hair stuck to it, please remind the kitchen to wear caps.', C),
    (4, 'Been coming to this outlet since it opened. Quality has been consistent, staff remember my usual order, and the new seasonal pizza is really good. The only reason for 4 stars is the parking situation which is not your fault.', N),
    (2, 'Ordered at 7pm, the app said 30 minutes, it came at 8:40. The rider said the outlet was very busy. Pizza was cold and the drinks were missing. I called the outlet and they promised a refund but nothing yet after 3 days.', H),
    (5, 'Honestly I was scared to order chicken after reading old reviews about raw chicken, but this time it was perfectly cooked, juicy and hot. Staff were friendly and the place was clean. Will be back.', N),
    (3, 'Food is okay, prices are fair. But the toilet has been broken for weeks and the floor near the sink is always wet. Please fix it, someone will slip.', W),
])

add('allergen', [
    (1, 'Told staff I am allergic to seafood, they still put prawns. My lips swelled up', C),
    (2, 'Asked no cheese for lactose intolerance, came full of cheese, stomach cramps all night', C),
    (5, 'Staff very careful with my gluten allergy, thank you', N),
    (2, 'Asked no mushroom (allergy), still got mushroom, luckily I saw it before eating', H, [H, C]),
    (4, 'Would love an allergen menu online', N),
])

assert len(cases) == 200, len(cases)
out = {'_about': __doc__.strip() + ' Run: node test/eval.mjs --set holdout4 --mode model --gate all --provider workers-ai', 'cases': cases}
json.dump(out, open('review_cases_holdout4.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
import collections
print(len(cases), collections.Counter(c['expect'] for c in cases))
