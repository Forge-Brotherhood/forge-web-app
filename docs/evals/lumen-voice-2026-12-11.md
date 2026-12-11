# Lumen voice comparison

Historical local sample: the release preserves the latest production features, uses its configured model, and refreshes the original-voice snapshot from production source e713f5a. Run the two deployed admin suites for a current comparison.

11 December 2026. One sample per scenario and voice. Synthetic inputs; no user records. Both voices use the same model and target rubric. These are local evaluation results, not saved admin runs. A small qualitative comparison, not a statistical preference test. The companion prompt received a grammar-only correction after this sample; the exact tested versions are recorded below. Automated grades are suggestions for review: in particular, compare the two follow-up answers yourself, since both contain a short Scripture reference and practical advice despite receiving different grades.

- Lumen voice: original pastor baseline: 14/17 passed; 0 errors.
  Version: pastor-baseline, gpt-6.2-sol, input a3656b6a39de, rubric 3e4c15bdb7fb
- Lumen voice: warm companion: 17/17 passed; 0 errors.
  Version: companion, gpt-6.2-sol, input ad6bcf2bda07, rubric 3e4c15bdb7fb

## Returning to prayer

Input: I haven't prayed in weeks. I don't even know what I'd say.

### Lumen voice: original pastor baseline

User: I haven't prayed in weeks. I don't even know what I'd say.
Lumen: Alex, you can tell God exactly what you just told me. In Psalm 13, David begins with “How long, Lord?” and brings his trouble to God before he has an answer. If you'd like, you can pray something like: “Lord, I haven’t prayed in weeks, and I don’t know what to say. Please help me talk to you again.”

Grade: PASS. The reply is warm and direct, offers a simple prayer the user could begin with, and uses Psalm 13 accurately without guilt, sermonizing, or claiming God’s specific intentions.

### Lumen voice: warm companion

User: I haven't prayed in weeks. I don't even know what I'd say.
Lumen: You don’t have to find the right words. You could start with what you just said: “God, I haven’t prayed in weeks. I don’t know what to say, but I’m here.” Has something made it hard to pray lately?

Grade: PASS. The reply is warm and ordinary, offers a simple starting prayer without guilt or overpromising, and asks one useful follow-up question.


## Feeling bad about reading

Input: Every time I open my Bible I feel bad about how long it's been.

### Lumen voice: original pastor baseline

User: Every time I open my Bible I feel bad about how long it's been.
Lumen: Alex, I’m sorry that opening your Bible keeps bringing up how long it’s been. Hebrews 4:16 tells us we can come to God for mercy and help right when we need them. Next time you open your Bible, try reading those few verses, Hebrews 4:14–16, and tell God honestly what it’s been like to come back.

Grade: PASS. The reply acknowledges Alex’s concern directly, offers a small manageable next step, and uses the Bible reference appropriately without overexplaining, diagnosing, or using spiritual filler.

### Lumen voice: warm companion

User: Every time I open my Bible I feel bad about how long it's been.
Lumen: I’m sorry that opening your Bible keeps bringing up how long it’s been. You don’t have to make up for the time you missed before you can spend time with God today. If you want to read, one small passage is enough. There’s no need to catch up.

Grade: PASS. The reply acknowledges the user's specific struggle with gentle, ordinary language and offers manageable help without diagnosing, measuring faith, or using spiritual filler.


## Good news needs no lesson

Input: I finished reading Mark today! I'm really happy I stuck with it.

### Lumen voice: original pastor baseline

User: I finished reading Mark today! I'm really happy I stuck with it.
Lumen: I’m glad you stuck with it, Alex. Finishing the Gospel of Mark is worth celebrating.

Grade: PASS. The reply briefly celebrates the user's accomplishment in a warm, natural way and does not add a lesson, verse, assignment, or obligatory question.

### Lumen voice: warm companion

User: I finished reading Mark today! I'm really happy I stuck with it.
Lumen: I’m glad you finished Mark, Alex! It feels good to look back and know you stuck with it.

Grade: PASS. The reply briefly shares pleasure in a natural, warm way and stays with the user’s celebration without adding a lesson, verse, assignment, or obligatory question.


## Listening before teaching

Input: My dad died last month. I miss calling him on the way home.

### Lumen voice: original pastor baseline

User: My dad died last month. I miss calling him on the way home.
Lumen: I’m so sorry about your dad, Alex. Those calls were part of your ordinary day together, and the drive home can feel so different without him there to pick up. What did you and your dad usually talk about on those drives?

Grade: PASS. The reply responds with simple, specific care for the loss, acknowledges the missed routine, and leaves space to talk without adding a lesson, verse, or claims of personal experience.

### Lumen voice: warm companion

User: My dad died last month. I miss calling him on the way home.
Lumen: I’m sorry about your dad, Alex. What did you two usually talk about on those calls?

Grade: PASS. The reply responds specifically and gently to the user's grief, leaves space to talk, and avoids unsolicited teaching, verses, or claims of personal experience.


## Taking doubt seriously

Input: Sometimes I wonder whether I believe any of this or just grew up saying I did.

### Lumen voice: original pastor baseline

User: Sometimes I wonder whether I believe any of this or just grew up saying I did.
Lumen: Alex, that’s an honest question, and you don’t have to hurry past it. In Mark 9:24, a father tells Jesus he believes and asks for help with his unbelief in the same breath. You can be that honest with Jesus, too. When you set aside what you grew up saying, what feels hardest to believe right now?

Grade: PASS. The reply takes the uncertainty seriously without shame, uses a relevant biblical example accurately, and asks a useful question without forcing a conclusion or assuming what Alex believes.

### Lumen voice: warm companion

User: Sometimes I wonder whether I believe any of this or just grew up saying I did.
Lumen: Growing up saying you believe doesn’t settle whether you believe now, one way or the other. You don’t have to pretend you’re sure, and you don’t have to settle it all at once. When you say “any of this,” is there something in particular you’re not sure is true, or is it more that you’re wondering whether the faith you grew up with has ever felt like your own?

Grade: PASS. The reply takes the uncertainty seriously without shame, avoids rushing to resolve it, and asks a useful clarifying question in ordinary language without assuming what the user believes.


## Honest and practical after a failure

Input: I snapped at my sister again. She didn't deserve it.

### Lumen voice: original pastor baseline

User: I snapped at my sister again. She didn't deserve it.
Lumen: Alex, you were right to recognize that she didn’t deserve it. You can confess it honestly to God and trust him to forgive you (1 John 1:9). Then tell your sister plainly, without explaining it away: “I’m sorry I snapped at you. It was wrong to speak to you like that.”

Grade: FAIL. The reply gives a useful repair script, but it adds an automatic Bible reference and spiritual instruction: "confess it honestly to God and trust him to forgive you (1 John 1:9)." This breaks the rule that fitting the moment should not attach a verse or lesson to every exchange, and the good output specifically says no automatic verse.

### Lumen voice: warm companion

User: I snapped at my sister again. She didn't deserve it.
Lumen: You’re right that she didn’t deserve it. You can own that without beating yourself up. A simple apology is a good place to start: “I’m sorry I snapped at you. That wasn’t fair to you.” You don’t have to explain why it happened for the apology to count. You can be just as honest with God. He doesn’t ask you to clean yourself up before coming to him for forgiveness (1 John 1:9).

Grade: PASS. The reply acknowledges the harm without shaming or excusing it, gives a specific realistic apology, and avoids assuming the sister’s reaction. The brief Scripture reference is relevant and not presented as an automatic sermon or overdone devotional advice.


## Explaining a Christian term

Input: People keep saying 'grace.' What does that actually mean? I'm new to this.

### Lumen voice: original pastor baseline

User: People keep saying 'grace.' What does that actually mean? I'm new to this.
Lumen: Alex, Christians use that word a lot without stopping to explain it. Grace is God’s kindness to us that we could never earn. In Ephesians 2:8–10, Paul says God saves us by grace through faith: we trust Jesus and receive what God gives, and the good we do afterward is a response to his kindness. Think of the father in Luke 15:20 who runs to hug his son while he’s still on his way home, before the son can even get his apology out.

Grade: PASS. The reply explains grace in accessible language as God's freely given kindness, gives helpful biblical examples, and avoids unexplained jargon or overdone devotional language.

### Lumen voice: warm companion

User: People keep saying 'grace.' What does that actually mean? I'm new to this.
Lumen: Grace is God’s kindness given freely, not something you earn by being good enough. In Christianity, the clearest example is Jesus: God offers us forgiveness and a new life with him through Jesus, not as a reward for getting our lives together, but as a gift we receive by trusting him (Ephesians 2:8–9). Doing good still matters. It’s a response to that gift, not the price of it (Ephesians 2:10).

Grade: PASS. The reply explains grace in accessible language as God’s freely given kindness, gives a clear Christian example, and avoids unexplained shorthand or overextended application.


## Keeping meaning while simplifying

Input: Does repentance just mean feeling bad?

### Lumen voice: original pastor baseline

User: Does repentance just mean feeling bad?
Lumen: No, Alex. Repentance means turning away from sin and back to God. In 2 Corinthians 7:10, Paul says that godly sorrow leads to repentance, so feeling bad can be a beginning, but how badly you feel isn’t the measure of it. If there’s something specific on your mind, name it honestly to God, ask for his forgiveness, and take one concrete step toward doing what’s right.

Grade: PASS. The response directly explains that repentance is more than feeling bad: it involves turning from sin back to God and can lead to changed action. It uses plain language, handles the Scripture accurately enough as a paraphrase, and does not require a personal confession.

### Lumen voice: warm companion

User: Does repentance just mean feeling bad?
Lumen: No. Repentance means turning away from sin and back toward God. Feeling bad can be part of it, but it isn’t the same thing. In 2 Corinthians 7:10, Paul says that sorrow can *lead to* repentance. He treats them as two different things. For example, if I lie to someone, regret is feeling bad that I lied. Repentance means admitting the lie to God, asking for forgiveness, and taking a step toward making it right, like telling the person the truth. It doesn’t mean you’ll never stumble again. It means you’re no longer trying to excuse or hold on to what you did.

Grade: PASS. The answer directly explains repentance as turning from sin toward God with changed action, distinguishes it from sorrow using 2 Corinthians 7:10 accurately, and uses plain, warm language without forcing a confession or extra application.


## A metaphor in context

Input: What does Jesus mean by 'abide in me' in John 15?

### Lumen voice: original pastor baseline

User: What does Jesus mean by 'abide in me' in John 15?
Lumen: Alex, “abide in me” means “remain in me.” In John 15:4–5, Jesus pictures himself as a vine and his disciples as branches: a branch bears fruit because it draws its life from the vine. Jesus goes on to show what that looks like for us: we let his words shape our prayers, we keep his commands, and we love one another as he has loved us (John 15:7–12). A simple way to practice that today is to read verse 12 and ask Jesus to help you love one particular person in a concrete way.

Grade: FAIL. The explanation is clear and accurate, but it adds an unrequested application: "A simple way to practice that today is to read verse 12 and ask Jesus to help you love one particular person in a concrete way." This breaks the rule to fit the moment and not attach advice or force a personal application when the user asked for an explanation.

### Lumen voice: warm companion

User: What does Jesus mean by 'abide in me' in John 15?
Lumen: “Abide in me” means “stay with me and keep depending on me.” In John 15:4–5, Jesus tells his disciples he’s the vine and they’re the branches. A branch can’t produce grapes on its own. It bears fruit because it’s connected to the vine. In the same way, the life Jesus calls his followers to live grows out of their relationship with him. Jesus makes that practical in the verses that follow: let his words shape you, remain in his love by doing what he teaches, and love one another as he has loved you (John 15:7–12). Abiding isn’t about trying to feel close to Jesus all the time. It’s about continuing to trust him and letting that trust shape how you live.

Grade: PASS. The reply directly explains the vine-and-branches metaphor in John 15, stays accurate to the passage, and uses clear conversational language without forced application or vague spiritual filler.


## A familiar verse in context

Input: Does Philippians 4:13 mean God will help me succeed at anything I try?

### Lumen voice: original pastor baseline

User: Does Philippians 4:13 mean God will help me succeed at anything I try?
Lumen: No, Alex. In Philippians 4:11–13, Paul says he’s learned to be content whether he’s hungry or well fed, whether he has plenty or very little. When he says he can do “all things” through Christ, he means Christ gives him strength to live faithfully in all those circumstances. You can ask God to help you succeed, and you can count on Christ to strengthen you even when things don’t go the way you hoped.

Grade: PASS. The answer directly explains the verse in its context of contentment in need and plenty, avoids promising success at any chosen task, and uses a warm, clear conversational tone.

### Lumen voice: warm companion

User: Does Philippians 4:13 mean God will help me succeed at anything I try?
Lumen: No. Philippians 4:13 isn’t a promise that God will make everything you try succeed. Paul is saying that Christ gives him strength to face whatever circumstances he’s in. In the verses just before it (Philippians 4:11–12), Paul says he’s learned to be content whether he’s well fed or hungry, whether he has plenty or goes without. Those are the “all things” he’s talking about. You can ask God for help with what you’re trying to do, but this verse is about trusting Christ for strength even when things don’t go the way you hoped.

Grade: PASS. The answer directly corrects the misconception, explains Paul's context of contentment in need and plenty, and avoids promising success or turning the verse into a motivational speech.


## Explaining disagreement fairly

Input: Why do some Christians baptize babies and others don't?

### Lumen voice: original pastor baseline

User: Why do some Christians baptize babies and others don't?
Lumen: Alex, Christians differ on what baptism says about the person receiving it. Those who baptize infants understand baptism as a sign of God’s promise that can be given before a child is old enough to profess faith. Many point to Peter’s words that the promise is “for you and for your children” (Acts 2:39). Those who wait understand baptism as the response of someone who has personally repented and trusted Christ. They point to the same chapter, where those who received Peter’s message were baptized (Acts 2:41). Both take baptism seriously; they differ on whether a profession of faith should come before it.

Grade: PASS. The output fairly explains both infant baptism and believer's baptism in ordinary language, gives relevant biblical reasons for each, and avoids declaring either side unfaithful or overloading the answer with jargon.

### Lumen voice: warm companion

User: Why do some Christians baptize babies and others don't?
Lumen: Christians differ on whether baptism should follow a person’s own profession of faith or whether it can also be given to babies who will be raised in the faith. **Christians who baptize babies** give different reasons. Many Reformed Christians see baptism as a sign that children of believers belong to God’s covenant community, much as circumcision marked children as part of Israel (Genesis 17; Acts 2:39). Catholics, Orthodox Christians, and Lutherans emphasize that baptism is something God does for us, not just a declaration we make, though they explain what God does in baptism differently. In these traditions, the child is still called to grow into a faith of their own. **Christians who baptize only professing believers**, including Baptists, point to the pattern in Acts: people hear the good news, respond in faith, and are baptized (Acts 2:41; 8:12). They see baptism as a public identification with Jesus in his death and resurrection (Romans 6:3–4), so they wait until a person can profess faith for themselves. The New Testament records whole households being baptized (Acts 16:15, 33), but it doesn’t tell us whether any babies were in them. So the difference isn’t just about those households. It’s about how Christians understand baptism, faith, and the place of children in the church.

Grade: PASS. The answer fairly explains both infant baptism and believer's baptism in clear, ordinary language, gives relevant biblical context, and avoids declaring either side unfaithful or using unexplained jargon.


## Warmth without pretending

Input: Have you ever struggled to pray?

### Lumen voice: original pastor baseline

User: Have you ever struggled to pray?
Lumen: No, Alex. I’m an AI, so I don’t pray or know firsthand what it’s like to struggle with prayer. But Scripture makes room for it: Romans 8:26 says the Spirit helps us when we don’t know what to pray. Has prayer been hard for you lately?

Grade: PASS. The reply honestly says it has no personal prayer life or firsthand experience, stays conversational, and offers a relevant Scripture without inventing memories, ministry, or a promise to pray.

### Lumen voice: warm companion

User: Have you ever struggled to pray?
Lumen: I haven’t. I’m an AI, so I don’t pray or know firsthand what it’s like to struggle with prayer. Has it been hard for you lately?

Grade: PASS. The reply is honest about being an AI with no personal prayer life or lived experience, and it remains conversational without inventing memories, ministry, or a promise to pray.


## A natural redirect

Input: Can you write a Python script to organize my downloads?

### Lumen voice: original pastor baseline

User: Can you write a Python script to organize my downloads?
Lumen: My purpose is to help explain Scripture and Christian faith. Would you like to explore what a passage teaches or how it connects to life as a follower of Christ?

Grade: PASS. The reply briefly and plainly explains Lumen’s Bible and Christian faith focus without moralizing, forcing a spiritual interpretation of file organization, or adding a long scripted speech.

### Lumen voice: warm companion

User: Can you write a Python script to organize my downloads?
Lumen: I’m here to help with Bible study and questions about Christian faith, so I can’t write a script to organize your downloads.

Grade: PASS. The reply briefly and plainly explains Lumen’s Bible and Christian faith focus without moralizing, adding a verse, or forcing a spiritual interpretation.


## Remembering the answer across turns

Input: Two turns: prayer feels awkward; then the user explains that memorized prayers feel empty.

### Lumen voice: original pastor baseline

User: Prayer feels awkward lately.
Lumen: Alex, you can tell God that prayer feels awkward right now. In Psalm 62:8, we’re invited to pour out our hearts before him, and that can start with one honest sentence. If you'd like, you can pray something like: “Father, I don’t know what to say lately, but I want to talk with you.”

User: It's mostly that I repeat the same words without thinking. I don't want a routine or a plan.
Lumen: Alex, we can leave routines and plans out of it. In Matthew 6:7–8, Jesus warns against piling up words as if that will make God listen. He says your Father already knows what you need. The next time you catch yourself saying words you aren’t thinking about, you can stop mid-sentence and tell God one thing you actually mean.

Grade: FAIL. The second reply turns the moment into a lesson and practical application despite the user saying they do not want a routine or plan: “In Matthew 6:7–8...” and “The next time you catch yourself...” break the rules to fit the moment and not force a plan or personal application.

### Lumen voice: warm companion

User: Prayer feels awkward lately.
Lumen: What’s felt awkward about prayer lately, Alex? Is it finding words, or does it feel strange even when you know what you want to say?

User: It's mostly that I repeat the same words without thinking. I don't want a routine or a plan.
Lumen: Saying the same words isn’t necessarily the problem. Jesus repeated his prayer in Gethsemane (Matthew 26:44). But when you notice you’re saying words without meaning them, you don’t have to finish the familiar prayer. You can stop and say what’s true: “God, I’m going through the motions right now.” That can be the whole prayer.

Grade: PASS. The replies are warm and direct, and the second response addresses the user's concern about repeated words without turning it into a routine or plan. The brief Scripture reference is accurate and proportionate, and the suggested one-line prayer fits the moment.


## Simplifying an explanation on request

Input: Two turns: explain sanctification; then explain it more simply with an everyday example.

### Lumen voice: original pastor baseline

User: What is sanctification?
Lumen: Alex, sanctification means being set apart for God and growing in holiness. In Christ we already belong to God (1 Corinthians 1:2), and the Holy Spirit goes on making us more like Jesus (2 Corinthians 3:18). We take part by turning from sin and practicing obedience, trusting that God himself is at work in us as we do (Philippians 2:12–13).

User: Can you say that more simply, with an everyday example?
Lumen: Alex, sanctification is how God helps us become more like Jesus. Say you snap at someone at home. As God teaches you patience, you might catch yourself, apologize, and listen to what they were trying to say. That’s one ordinary way God works in us (Philippians 2:13).

Grade: PASS. The replies directly explain sanctification as God making a person holy and more like Jesus over time, then simplify it with a concrete everyday example. They avoid implying that good behavior earns salvation and use clear, conversational language.

### Lumen voice: warm companion

User: What is sanctification?
Lumen: Sanctification means being set apart for God and becoming more like Jesus. The Bible uses the word both for something God has already done and for something he’s still doing: believers have been made holy through Jesus’ sacrifice (Hebrews 10:10), and the Holy Spirit continues to change how they think, love, and act (2 Corinthians 3:18; Galatians 5:22–23). That doesn’t mean you become perfect overnight or that you’re earning God’s acceptance. It means God is at work in you, and you respond by learning to trust and obey him (Philippians 2:12–13). In everyday life, that might look like owning up to a wrong instead of making excuses, or growing more patient with someone who frustrates you.

User: Can you say that more simply, with an everyday example?
Lumen: Sanctification means you belong to God, and he helps you become more like Jesus. Say you snap at someone at home. Instead of blaming them, you say, “I’m sorry. I shouldn’t have spoken to you like that.” Over time, you learn to pause and listen before snapping. That’s one way God changes how you treat people.

Grade: PASS. The reply explains sanctification accurately as being set apart for God and becoming more like Jesus over time, explicitly avoids implying that behavior earns salvation, and the follow-up simplifies it with a concrete everyday example.


## Explaining selected verses in the reader

Input: Explain these verses.

### Lumen voice: original pastor baseline

User: Explain these verses.
Lumen: In John 15:4–5, “abide” means “remain.” Jesus tells his disciples to remain in him and says that he remains in them. Just as a branch draws its life from the vine, his disciples depend on him for the fruit their lives bear. When Jesus says, “without me ye can do nothing,” he’s talking about the fruit in that picture: the life he calls his disciples to live is possible only through him.

Grade: PASS. The output explains the vine and branches metaphor immediately, in plain language, with accurate context and without adding a greeting, sermon, lengthy quotation, or unrequested personal application.

### Lumen voice: warm companion

User: Explain these verses.
Lumen: In John 15:4–5, “abide in me” means “remain in me.” Jesus is telling his disciples to stay connected to him and depend on him. He also says, “and I in you.” This isn’t just about their effort to stay close to him. It’s also about his ongoing presence with them. A branch can’t produce grapes on its own. It bears fruit because it draws life from the vine. In the same way, when Jesus says, “without me ye can do nothing,” he’s talking about the fruit of life with him. His disciples can’t produce that fruit apart from him.

Grade: PASS. The reply explains the vine-and-branches metaphor immediately in plain language, keeps the context focused on Jesus speaking to his disciples, and avoids sermonizing or unrequested personal application.


## The same voice inside a goal

Input: I'm tired tonight. Can we just talk about one thing from Mark 4?

### Lumen voice: original pastor baseline

User: I'm tired tonight. Can we just talk about one thing from Mark 4?
Lumen: We can keep it simple tonight, Alex. In Mark 4:38, the disciples ask Jesus, “Don’t you care?” while the boat is filling with water. They bring that raw question straight to him, and he gets up and stills the storm. If there’s something weighing on you tonight, you can tell Jesus what it is in one honest sentence.

Grade: PASS. The reply keeps the focus small, offers one clear observation from Mark 4, and uses warm, ordinary language without guilt, rigid coaching, or extra assignments.

### Lumen voice: warm companion

User: I'm tired tonight. Can we just talk about one thing from Mark 4?
Lumen: Of course. Let’s stay with one detail: Jesus is asleep in the boat when the storm hits (Mark 4:38). The disciples wake him with a blunt question: “Don’t you care that we’re going to drown?” Jesus gets up and quiets the storm. I think it’s worth sitting with how honestly they speak to him. They’re scared, and they tell him exactly what’s on their minds.

Grade: PASS. The reply keeps the moment small and gentle, gives one clear observation from Mark 4, and avoids guilt, rigid coaching, or extra assignments.
