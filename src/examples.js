/* Three worked examples. The texts were written for this page.
 * The map, formalization, added premises, appraisal and plain-language brief were prepared by Claude ahead of time.
 * Every machine check on them runs live in the browser when the example is shown.
 */
var SEQ_EXAMPLES = [
  {
    key: 'everyday',
    label: 'Opinion post',
    text: "Remote work is failing, and it is time to say so plainly.\n\nLast year my company let the engineering team work from home. Before the change, the team closed 120 tickets a month. After it, the team closed 96. That is a 30% collapse in output.\n\nIt is not just us. A survey of 400 managers found that 212 of them, or 61%, believe remote employees are less productive. Managers are the people who see the work, so they know.\n\nThe reason is obvious. People who are not watched do not work. At home nobody is watching, so people at home do not work. A friend of mine who works remotely told me he does his laundry during meetings.\n\nA company cannot survive unless its people work. So every company should bring its people back to the office.",
    map: {
      title: 'Remote work is failing',
      genre: 'everyday',
      thesis: 'Every company should bring its people back to the office.',
      summary: 'The author reports a drop in output at one team and a survey of managers, then explains the drop with a general claim that unwatched people do not work. The author adds that a company needs its people to work in order to survive, and concludes that every company should end remote work.',
      nodes: [
        { id: 'n1', role: 'evidence', text: "After the author's engineering team began working from home, the tickets it closed each month fell from 120 to 96.", quote: 'the team closed 120 tickets a month. After it, the team closed 96' },
        { id: 'n2', role: 'evidence', text: 'In a survey of 400 managers, 212 said that remote employees are less productive.', quote: '212 of them, or 61%, believe remote employees are less productive' },
        { id: 'n3', role: 'premise', text: 'People who are not watched do not work.', quote: 'People who are not watched do not work.' },
        { id: 'n4', role: 'premise', text: 'Nobody is watching people who are at home.', quote: 'At home nobody is watching' },
        { id: 'n5', role: 'intermediate', text: 'People who are at home do not work.', quote: 'so people at home do not work' },
        { id: 'n6', role: 'evidence', text: 'A friend of the author who works remotely does his laundry during meetings.', quote: 'he does his laundry during meetings' },
        { id: 'n7', role: 'premise', text: 'A company cannot survive unless its people work.', quote: 'A company cannot survive unless its people work.' },
        { id: 'n8', role: 'conclusion', text: 'Every company should bring its people back to the office.', quote: 'every company should bring its people back to the office' }
      ],
      steps: [
        { id: 's1', from: ['n3', 'n4'], to: 'n5', kind: 'deductive', note: 'The two general claims are meant to yield the claim about people at home by logic alone.' },
        { id: 's2', from: ['n1'], to: 'n5', kind: 'causal', note: 'The fall in closed tickets is taken to show that working from home stops people from working.' },
        { id: 's3', from: ['n2'], to: 'n5', kind: 'testimony', note: "The managers' beliefs are taken as proof of how remote employees perform." },
        { id: 's4', from: ['n6'], to: 'n3', kind: 'generalization', note: "One friend's behaviour is offered as support for a claim about all unwatched people." },
        { id: 's5', from: ['n5', 'n7'], to: 'n8', kind: 'deductive', note: 'The claim about people at home and the claim about survival are meant to yield the recommendation.' }
      ],
      main_conclusion: 'n8',
      has_statistics: true
    },
    formal: {
      arguments: [
        {
          id: 'A1', title: 'Why people at home do not work', target: 'n5', logic: 'classical',
          vocabulary: [
            { symbol: 'Watched(x)', meaning: 'x is being watched' },
            { symbol: 'Works(x)', meaning: 'x works' },
            { symbol: 'AtHome(x)', meaning: 'x is at home' }
          ],
          premises: [
            { node: 'n3', formula: 'all x. (~Watched(x) -> ~Works(x))', reading: 'Anyone who is not watched does not work.' },
            { node: 'n4', formula: 'all x. (AtHome(x) -> ~Watched(x))', reading: 'Anyone who is at home is not watched.' }
          ],
          conclusion: { node: 'n5', formula: 'all x. (AtHome(x) -> ~Works(x))', reading: 'Anyone who is at home does not work.' },
          choices: ['The author says "do not work" without qualification, so the claims are formalized as holding of everyone, with no exceptions.'],
          meaning_shifts: []
        },
        {
          id: 'A2', title: 'From survival to the recommendation', target: 'n8', logic: 'classical',
          vocabulary: [
            { symbol: 'AtHome(x)', meaning: 'x is at home' },
            { symbol: 'Works(x)', meaning: 'x works' },
            { symbol: 'Company(c)', meaning: 'c is a company' },
            { symbol: 'Employs(c, x)', meaning: 'c employs x' },
            { symbol: 'Survives(c)', meaning: 'c survives' },
            { symbol: 'ShouldRecall(c)', meaning: 'c should bring its people back to the office' }
          ],
          premises: [
            { node: 'n5', formula: 'all x. (AtHome(x) -> ~Works(x))', reading: 'Anyone who is at home does not work.' },
            { node: 'n7', formula: 'all c. (Survives(c) -> some x. (Employs(c, x) & Works(x)))', reading: 'A company survives only if at least one of the people it employs works.' }
          ],
          conclusion: { node: 'n8', formula: 'all c. (Company(c) -> ShouldRecall(c))', reading: 'Every company should bring its people back to the office.' },
          choices: [
            '"Unless its people work" is read in the weakest way that still supports the author: a company needs at least one working employee.',
            'The conclusion is about every company, so it is formalized as a claim about all companies and not only the ones with remote staff.'
          ],
          meaning_shifts: [
            { term: 'do not work', sense_a: 'do no work at all, which is what the survival premise needs', sense_b: 'work somewhat less, which is the most the ticket numbers could show', where: 'The evidence in the second paragraph supports the weaker sense, and the final argument relies on the stronger one.' }
          ]
        }
      ]
    },
    repairs: {
      repairs: [
        {
          argument: 'A2',
          bridges: [
            { formula: 'all c. all x. ((Company(c) & Employs(c, x)) -> AtHome(x))', reading: 'Everyone employed by any company is at home.', why: 'Without this, a company could employ people who are not at home, and they could work.' },
            { formula: 'all c. ((Company(c) & ~Survives(c)) -> ShouldRecall(c))', reading: 'Any company that cannot survive as it is should bring its people back to the office.', why: 'The stated premises are about what is the case, and the conclusion is about what companies should do.' }
          ],
          vocabulary: [],
          note: 'These two additions are the smallest set found that makes the recommendation follow.'
        }
      ]
    },
    numbers: {
      claims: [
        { id: 'c1', quote: 'the team closed 120 tickets a month. After it, the team closed 96. That is a 30% collapse', what: 'The size of the fall in closed tickets.', type: 'arith', op: 'percent_change', a: '120', b: '96', reported: '30' },
        { id: 'c2', quote: '212 of them, or 61%, believe remote employees are less productive', what: 'The share of managers who hold this belief.', type: 'arith', op: 'percent_of', a: '212', b: '400', reported: '61' }
      ]
    },
    // the checked argument as plain prose; each "formula" is what a second reading of the sentence gave
    brief: {
      sentences: [
        { text: 'Anyone who is not watched does not work.', says: ['A1.P1'], formula: 'all x. (~Watched(x) -> ~Works(x))' },
        { text: 'Anyone who is at home is not watched.', says: ['A1.P2'], formula: 'all x. (AtHome(x) -> ~Watched(x))' },
        { text: 'So anyone who is at home does not work.', says: ['A1.C'], formula: 'all x. (AtHome(x) -> ~Works(x))' },
        { text: 'A company survives only if at least one of the people the company employs works.', says: ['A2.P2'], formula: 'all c. (Survives(c) -> some x. (Employs(c, x) & Works(x)))' },
        { text: 'The argument assumes that everyone employed by any company is at home.', says: ['A2.H1'], formula: 'all c. all x. ((Company(c) & Employs(c, x)) -> AtHome(x))' },
        { text: 'The argument assumes that any company which cannot survive should bring its people back to the office.', says: ['A2.H2'], formula: 'all c. ((Company(c) & ~Survives(c)) -> ShouldRecall(c))' },
        { text: 'So every company should bring its people back to the office.', says: ['A2.C'], formula: 'all c. (Company(c) -> ShouldRecall(c))' }
      ]
    },
    appraisal: {
      verdict: 'does_not_follow',
      headline: 'The recommendation follows only if every employee of every company already works from home, which is false.',
      explanation: 'The small argument about unwatched people is valid as stated. The main argument is not: the prover finds a situation in which both stated premises are true and the conclusion is false. Two added premises close the gap, and one of them is plainly untrue. The evidence offered for the key premise is also weak, and both of the percentages in the post are miscalculated.',
      bridges: [
        { argument: 'A2', id: 'H1', rating: 'contradicted', reason: "Many companies employ people who work on site, and the author's own team worked in an office until last year. The argument can at most reach companies whose whole staff is remote." },
        { argument: 'A2', id: 'H2', rating: 'contestable', reason: 'This assumes that returning to the office is the remedy for a company that cannot survive. The post gives no reason to prefer it to other remedies.' }
      ],
      steps: [
        { step: 's2', rating: 'weak', standard: 'Causal inference from a before-and-after comparison', reason: 'One team was compared with itself at two times, with no comparison group. Anything else that changed in that year could explain the fall, and a fall in tickets is not the same as people doing no work.', would_need: 'A comparison with similar teams that stayed in the office over the same period would be needed.' },
        { step: 's3', rating: 'weak', standard: 'Testimony about a measurable fact', reason: 'The survey measures what managers believe, not how much remote employees produce. Belief by a narrow majority is poor evidence for a claim that could be measured directly.', would_need: 'Output data for remote and on-site employees doing comparable work would be needed.' },
        { step: 's4', rating: 'unsupported', standard: 'Generalization from a single case', reason: 'One friend doing laundry during meetings cannot support a claim about everyone who is not watched.', would_need: 'A representative sample of unwatched workers would be needed.' }
      ],
      overreach: [
        { claim: 'Every company should bring its people back to the office.', issue: 'scope', explanation: 'The evidence concerns one engineering team and the opinions of 400 managers. The conclusion is about every company.' },
        { claim: 'People at home do not work.', issue: 'magnitude', explanation: 'The strongest reading of the ticket numbers is a 20% fall in one measure of output. The argument needs the far stronger claim that remote workers do no work at all.' }
      ],
      fidelity: [
        'The author might mean "most people" where the formalization says "everyone". On that reading the first argument would no longer be valid as stated.'
      ]
    }
  },
  {
    key: 'philosophy',
    label: 'Philosophy',
    text: "Here is an argument that Goldbach's conjecture is true, with no mathematics required.\n\nMathematical truths are not contingent. If Goldbach's conjecture is true, it is necessarily true, and if it is false, it is necessarily false. So either the conjecture is necessarily true or it is necessarily false.\n\nNobody has found a counterexample, and nobody has proved that one must exist. So it is certainly possible that the conjecture is true.\n\nBut if the conjecture were necessarily false, it would not be possible for it to be true. Since it is possible, the conjecture is not necessarily false. The only option left is that it is necessarily true.\n\nTherefore Goldbach's conjecture is true.",
    map: {
      title: "A proof of Goldbach's conjecture without mathematics",
      genre: 'philosophy',
      thesis: "Goldbach's conjecture is true.",
      summary: 'The author argues that the conjecture must be either necessarily true or necessarily false. The author then claims that it is possible for the conjecture to be true, because nobody has ruled it out, and concludes that it cannot be necessarily false and so must be true.',
      nodes: [
        { id: 'n1', role: 'premise', text: "If Goldbach's conjecture is true, then it is necessarily true, and if it is false, then it is necessarily false.", quote: 'If Goldbach\'s conjecture is true, it is necessarily true, and if it is false, it is necessarily false.' },
        { id: 'n2', role: 'intermediate', text: 'The conjecture is either necessarily true or necessarily false.', quote: 'either the conjecture is necessarily true or it is necessarily false' },
        { id: 'n3', role: 'evidence', text: 'Nobody has found a counterexample to the conjecture, and nobody has proved that one must exist.', quote: 'Nobody has found a counterexample, and nobody has proved that one must exist.' },
        { id: 'n4', role: 'intermediate', text: 'It is possible that the conjecture is true.', quote: 'it is certainly possible that the conjecture is true' },
        { id: 'n5', role: 'premise', text: 'If the conjecture were necessarily false, it would not be possible for it to be true.', quote: 'if the conjecture were necessarily false, it would not be possible for it to be true' },
        { id: 'n6', role: 'conclusion', text: "Goldbach's conjecture is true.", quote: "Therefore Goldbach's conjecture is true." }
      ],
      steps: [
        { id: 's1', from: ['n1'], to: 'n2', kind: 'deductive', note: 'The claim that the conjecture is necessary either way is meant to follow by logic from the two conditionals.' },
        { id: 's2', from: ['n3'], to: 'n4', kind: 'other', note: 'The fact that the conjecture has not been refuted is taken to show that it is possible for it to be true.' },
        { id: 's3', from: ['n2', 'n4', 'n5'], to: 'n6', kind: 'deductive', note: 'Ruling out necessary falsehood is meant to leave necessary truth, and so truth, as the only option.' }
      ],
      main_conclusion: 'n6',
      has_statistics: false
    },
    formal: {
      arguments: [
        {
          id: 'A1', title: 'Necessary either way', target: 'n2', logic: 'S5',
          vocabulary: [{ symbol: 'G', meaning: "Goldbach's conjecture is true" }],
          premises: [
            { node: 'n1', formula: '(G -> []G) & (~G -> []~G)', reading: 'If the conjecture is true, it is necessarily true, and if it is false, it is necessarily false.' }
          ],
          conclusion: { node: 'n2', formula: '[]G | []~G', reading: 'The conjecture is necessarily true or necessarily false.' },
          choices: ['"Necessarily" is read as mathematical necessity, for which S5 is the standard logic.'],
          meaning_shifts: []
        },
        {
          id: 'A2', title: 'From possibility to truth', target: 'n6', logic: 'S5',
          vocabulary: [
            { symbol: 'G', meaning: "Goldbach's conjecture is true" },
            { symbol: 'NotRuledOutG', meaning: 'for all anyone knows, the conjecture is true' }
          ],
          premises: [
            { node: 'n2', formula: '[]G | []~G', reading: 'The conjecture is necessarily true or necessarily false.' },
            { node: 'n4', formula: 'NotRuledOutG', reading: 'For all anyone knows, the conjecture is true.' },
            { node: 'n5', formula: '[]~G -> ~<>G', reading: 'If the conjecture is necessarily false, then it is not possible for it to be true.' }
          ],
          conclusion: { node: 'n6', formula: 'G', reading: "Goldbach's conjecture is true." },
          choices: [
            'The possibility claimed in the third paragraph rests on the fact that nobody has refuted the conjecture. That is possibility relative to what is known, so it is given its own symbol and is not written with the possibility operator.'
          ],
          meaning_shifts: [
            { term: 'possible', sense_a: 'not ruled out by what anyone currently knows', sense_b: 'true in at least one way that mathematics could have been', where: 'The third paragraph establishes the first sense. The fourth paragraph needs the second sense.' }
          ]
        }
      ]
    },
    repairs: {
      repairs: [
        {
          argument: 'A2',
          bridges: [
            { formula: 'NotRuledOutG -> <>G', reading: 'If the conjecture has not been ruled out, then it is possible, in the mathematical sense, for it to be true.', why: 'The argument needs to move from what is possible for all anyone knows to what is possible in the sense that contrasts with necessary falsehood.' }
          ],
          vocabulary: [],
          note: 'This is the single premise that connects the two senses of "possible".'
        }
      ]
    },
    numbers: { claims: [] },
    brief: {
      sentences: [
        { text: "If Goldbach's conjecture is true, the conjecture is necessarily true, and if the conjecture is false, the conjecture is necessarily false.", says: ['A1.P1'], formula: '(G -> []G) & (~G -> []~G)' },
        { text: 'So the conjecture is necessarily true or necessarily false.', says: ['A1.C'], formula: '[]G | []~G' },
        { text: 'Nobody has ruled out that the conjecture is true.', says: ['A2.P2'], formula: 'NotRuledOutG' },
        { text: 'The argument assumes that if nobody has ruled out that the conjecture is true, then it is mathematically possible for the conjecture to be true.', says: ['A2.H1'], formula: 'NotRuledOutG -> <>G' },
        { text: "So Goldbach's conjecture is true.", says: ['A2.C'], formula: 'G' }
      ]
    },
    appraisal: {
      verdict: 'does_not_follow',
      headline: 'The argument is valid only if "possible" keeps one meaning throughout, and it does not.',
      explanation: 'The first step is valid as stated. The second is not: the prover finds a situation in which the conjecture is false although nobody has ruled it out. One added premise closes the gap, and it says that whatever has not been refuted is mathematically possible. That premise is the whole argument in disguise, because a false mathematical claim is impossible however long it goes unrefuted.',
      bridges: [
        { argument: 'A2', id: 'H1', rating: 'doubtful', reason: 'For mathematical claims, not being ruled out does not make a claim possible. If the conjecture is false, then by the first premise it is necessarily false, and it stays impossible while nobody knows this.' }
      ],
      steps: [
        { step: 's2', rating: 'weak', standard: 'Argument from ignorance', reason: 'The absence of a known counterexample shows that the conjecture is possible for all anyone knows. It does not show the stronger kind of possibility that the rest of the argument uses.', would_need: 'A proof that the conjecture is consistent with the axioms of arithmetic would be needed, and even that would not settle its truth.' }
      ],
      overreach: [],
      fidelity: [
        'If "possible" in the third paragraph is read with the possibility operator, the argument becomes valid as stated in the logics T, S4 and S5. The weakness then moves into that premise, which would no longer be supported by the evidence given for it.'
      ]
    }
  },
  {
    key: 'science',
    label: 'Research abstract',
    text: "Gratitude journaling improves academic performance\n\nAbstract. We tested whether daily gratitude journaling improves academic performance. We recruited 80 undergraduate volunteers from one introductory psychology course. Students chose whether to join the journaling group (n = 38) or the comparison group (n = 44). After six weeks, the journaling group scored higher on the final exam (M = 78.4, SD = 9.1) than the comparison group (M = 74.6, SD = 10.2), t(78) = 1.77, p = .03, d = 0.39. Within the journaling group, the number of entries written was correlated with exam score, r(36) = .41, p = .011. In the journaling group, 27 of 38 students (71%) reported feeling more motivated to study.\n\nConclusions. Gratitude journaling causes better exam performance. Universities should adopt journaling programs to raise student achievement.",
    map: {
      title: 'Gratitude journaling improves academic performance',
      genre: 'empirical',
      thesis: 'Universities should adopt journaling programs to raise student achievement.',
      summary: 'The authors compare the exam scores of students who chose to keep a gratitude journal with those of students who did not. They report a higher mean score among journalers, a correlation between entries and scores, and a self-reported rise in motivation. From these they infer that journaling causes better performance and that universities should adopt it.',
      nodes: [
        { id: 'n1', role: 'evidence', text: 'The students themselves chose whether to join the journaling group or the comparison group.', quote: 'Students chose whether to join the journaling group (n = 38) or the comparison group (n = 44).' },
        { id: 'n2', role: 'evidence', text: 'The journaling group had a higher mean score on the final exam than the comparison group.', quote: 'the journaling group scored higher on the final exam (M = 78.4, SD = 9.1) than the comparison group' },
        { id: 'n3', role: 'evidence', text: 'The difference between the groups was reported as statistically significant.', quote: 't(78) = 1.77, p = .03, d = 0.39' },
        { id: 'n4', role: 'evidence', text: 'Among the journalers, students who wrote more entries had higher exam scores.', quote: 'the number of entries written was correlated with exam score, r(36) = .41, p = .011' },
        { id: 'n5', role: 'evidence', text: 'Most journalers reported feeling more motivated to study.', quote: '27 of 38 students (71%) reported feeling more motivated to study' },
        { id: 'n6', role: 'intermediate', text: 'Gratitude journaling causes better exam performance.', quote: 'Gratitude journaling causes better exam performance.' },
        { id: 'n7', role: 'conclusion', text: 'Universities should adopt journaling programs to raise student achievement.', quote: 'Universities should adopt journaling programs to raise student achievement.' }
      ],
      steps: [
        { id: 's1', from: ['n2', 'n3'], to: 'n6', kind: 'causal', note: 'A significant difference in exam scores between the two groups is taken to show that journaling caused the higher scores.' },
        { id: 's2', from: ['n4'], to: 'n6', kind: 'causal', note: 'The link between the number of entries and the score is offered as further evidence of a causal effect.' },
        { id: 's3', from: ['n5'], to: 'n6', kind: 'explanation', note: 'Self-reported motivation is offered as the way in which journaling raises scores.' },
        { id: 's4', from: ['n6'], to: 'n7', kind: 'normative', note: 'The causal claim is taken to justify a recommendation to universities in general.' }
      ],
      main_conclusion: 'n7',
      has_statistics: true
    },
    formal: {
      arguments: [
        {
          id: 'A1', title: 'From the group difference to a cause', target: 'n6', logic: 'classical',
          vocabulary: [
            { symbol: 'SampleDifference', meaning: 'in this sample, the journaling group scored higher than the comparison group' },
            { symbol: 'ReportedSignificant', meaning: 'the difference was reported as statistically significant' },
            { symbol: 'JournalingCauses', meaning: 'gratitude journaling causes better exam performance' }
          ],
          premises: [
            { node: 'n2', formula: 'SampleDifference', reading: 'In this sample, the journaling group scored higher than the comparison group.' },
            { node: 'n3', formula: 'ReportedSignificant', reading: 'The difference was reported as statistically significant.' }
          ],
          conclusion: { node: 'n6', formula: 'JournalingCauses', reading: 'Gratitude journaling causes better exam performance.' },
          choices: ['The inference is causal and not deductive, so the evidence and the conclusion are written as plain statements. The check then shows exactly what must be added for the conclusion to follow.'],
          meaning_shifts: []
        },
        {
          id: 'A2', title: 'From the cause to the recommendation', target: 'n7', logic: 'classical',
          vocabulary: [
            { symbol: 'JournalingCauses', meaning: 'gratitude journaling causes better exam performance' },
            { symbol: 'UniversitiesShouldAdopt', meaning: 'universities should adopt journaling programs' }
          ],
          premises: [
            { node: 'n6', formula: 'JournalingCauses', reading: 'Gratitude journaling causes better exam performance.' }
          ],
          conclusion: { node: 'n7', formula: 'UniversitiesShouldAdopt', reading: 'Universities should adopt journaling programs.' },
          choices: ['The recommendation is treated as a single claim about universities in general, which is how the abstract states it.'],
          meaning_shifts: []
        }
      ]
    },
    repairs: {
      repairs: [
        {
          argument: 'A1',
          bridges: [
            { formula: '(SampleDifference & ReportedSignificant) -> NotChance', reading: 'A difference that was reported as significant is not a product of chance.', why: 'The premises describe one sample, and the conclusion needs the difference to be real.' },
            { formula: 'GroupsComparable', reading: 'The two groups were alike in everything else that affects exam scores.', why: 'A real difference between groups shows a cause only if nothing else distinguishes the groups.' },
            { formula: '(SampleDifference & NotChance & GroupsComparable) -> JournalingCauses', reading: 'If two comparable groups differ in their scores, and the difference is not chance, then journaling caused it.', why: 'This is the principle that turns a controlled comparison into a causal claim.' }
          ],
          vocabulary: [
            { symbol: 'NotChance', meaning: 'the difference between the groups is not a product of chance' },
            { symbol: 'GroupsComparable', meaning: 'the two groups were alike in everything else that affects exam scores' }
          ],
          note: 'These are the standard assumptions behind a causal reading of a difference between two groups.'
        },
        {
          argument: 'A2',
          bridges: [
            { formula: 'JournalingCauses -> WorksElsewhere', reading: 'If journaling raised scores for these volunteers, it will raise scores for students at universities in general.', why: 'The premise is about the students in this study, and the conclusion is about universities in general.' },
            { formula: 'WorksElsewhere -> UniversitiesShouldAdopt', reading: 'Universities should adopt any program that raises exam scores for their students.', why: 'The premise states a fact, and the conclusion states what universities should do.' }
          ],
          vocabulary: [
            { symbol: 'WorksElsewhere', meaning: 'journaling raises exam scores for students at universities in general' }
          ],
          note: 'The recommendation needs both a generalization and a value judgment.'
        }
      ]
    },
    numbers: {
      claims: [
        { id: 'c1', quote: 'We recruited 80 undergraduate volunteers … journaling group (n = 38) or the comparison group (n = 44)', what: 'The two group sizes against the total recruited.', type: 'arith', op: 'sum', parts: ['38', '44'], reported: '80' },
        { id: 'c2', quote: 't(78) = 1.77, p = .03', what: 'The p-value for the difference in exam scores.', type: 'test', kind: 't', df1: '78', value: '1.77', p: { rel: '=', value: '.03' }, tails: null },
        { id: 'c3', quote: '(M = 78.4, SD = 9.1) than the comparison group (M = 74.6, SD = 10.2), t(78) = 1.77', what: 'The t statistic against the printed means and standard deviations.', type: 'summary_t', m1: '78.4', sd1: '9.1', n1: '38', m2: '74.6', sd2: '10.2', n2: '44', t: '1.77' },
        { id: 'c4', quote: 't(78) = 1.77, p = .03, d = 0.39', what: 'The effect size against the t statistic.', type: 'effect', t: '1.77', n1: '38', n2: '44', d: '0.39' },
        { id: 'c5', quote: 'journaling group (n = 38) or the comparison group (n = 44) … t(78)', what: 'The degrees of freedom against the group sizes.', type: 'df', df: '78', n: '38', n2: '44', design: 'independent' },
        { id: 'c6', quote: 'r(36) = .41, p = .011', what: 'The p-value for the correlation between entries and score.', type: 'test', kind: 'r', df1: '36', value: '.41', p: { rel: '=', value: '.011' }, tails: null },
        { id: 'c7', quote: '27 of 38 students (71%) reported feeling more motivated', what: 'The share of journalers who reported more motivation.', type: 'arith', op: 'percent_of', a: '27', b: '38', reported: '71' }
      ]
    },
    brief: {
      sentences: [
        { text: 'In this sample, the journaling group scored higher than the comparison group.', says: ['A1.P1'], formula: 'SampleDifference' },
        { text: 'The difference between the groups was reported as statistically significant.', says: ['A1.P2'], formula: 'ReportedSignificant' },
        { text: 'The argument assumes that a difference which was reported as significant is not a product of chance.', says: ['A1.H1'], formula: '(SampleDifference & ReportedSignificant) -> NotChance' },
        { text: 'The argument assumes that the two groups were alike in everything else that affects exam scores.', says: ['A1.H2'], formula: 'GroupsComparable' },
        { text: 'The argument assumes that if two comparable groups differ in their scores, and the difference is not a product of chance, then journaling caused the difference.', says: ['A1.H3'], formula: '(SampleDifference & NotChance & GroupsComparable) -> JournalingCauses' },
        { text: 'So gratitude journaling causes better exam performance.', says: ['A1.C'], formula: 'JournalingCauses' },
        { text: 'The argument assumes that if journaling raised scores for these volunteers, then journaling will raise scores for students at universities in general.', says: ['A2.H1'], formula: 'JournalingCauses -> WorksElsewhere' },
        { text: 'The argument assumes that universities should adopt any program that raises exam scores for their students.', says: ['A2.H2'], formula: 'WorksElsewhere -> UniversitiesShouldAdopt' },
        { text: 'So universities should adopt journaling programs.', says: ['A2.C'], formula: 'UniversitiesShouldAdopt' }
      ]
    },
    appraisal: {
      verdict: 'does_not_follow',
      headline: 'Neither conclusion follows: the key result is not significant when recomputed, and the students chose their own groups.',
      explanation: 'The causal claim needs three added premises. The first is undercut by the recomputed p-value, which is .081 and not the reported .03. The second is contradicted by the design, because students selected themselves into the groups. The recommendation to universities needs two further premises, a generalization and a value judgment, and the abstract supports neither.',
      bridges: [
        { argument: 'A1', id: 'H1', rating: 'contradicted', reason: 'The reported p-value does not match the reported t statistic. Recomputed, the result is p = .081, which does not meet the usual .05 threshold, so chance is not ruled out.' },
        { argument: 'A1', id: 'H2', rating: 'contradicted', reason: 'The abstract says that students chose their group. Students who choose to journal may differ in diligence or motivation, and those traits also raise exam scores.' },
        { argument: 'A1', id: 'H3', rating: 'plausible', reason: 'This is the ordinary logic of a controlled comparison. It is sound when its conditions are met.' },
        { argument: 'A2', id: 'H1', rating: 'contestable', reason: 'The sample is 80 volunteers from a single course. Nothing in the abstract shows that the effect would hold for other students or other subjects.' },
        { argument: 'A2', id: 'H2', rating: 'contestable', reason: 'A program can raise scores and still not be worth adopting, depending on its cost and on the alternatives. The abstract considers neither.' }
      ],
      steps: [
        { step: 's1', rating: 'unsupported', standard: 'Causal inference from a non-randomized comparison', reason: 'Without random assignment, a difference between the groups cannot be attributed to journaling. The difference is also not significant once the p-value is recomputed.', would_need: 'Random assignment to the two groups and a result that survives a correct analysis would be needed.' },
        { step: 's2', rating: 'weak', standard: 'Correlation within a self-selected group', reason: 'More conscientious students may both write more entries and score higher. The correlation is real as reported, but it fits that explanation as well as the causal one.', would_need: 'A design that assigns the number of entries, or a measure of prior achievement to adjust for, would be needed.' },
        { step: 's3', rating: 'weak', standard: 'Self-report as evidence of a mechanism', reason: 'Feeling more motivated is not the same as studying more or scoring higher, and the comparison group was not asked the same question.', would_need: 'A measured mediator, such as study hours recorded in both groups, would be needed.' },
        { step: 's4', rating: 'weak', standard: 'Policy recommendation from a single small study', reason: 'One unreplicated study of volunteers from one course is thin support for a recommendation to universities in general.', would_need: 'Replication in other settings and an estimate of costs would be needed.' }
      ],
      overreach: [
        { claim: 'Gratitude journaling causes better exam performance.', issue: 'causation', explanation: 'The design supports, at most, an association between choosing to journal and scoring higher.' },
        { claim: 'Universities should adopt journaling programs.', issue: 'scope', explanation: 'The evidence comes from 80 volunteers in one course at one institution.' }
      ],
      fidelity: [
        'The causal inference is not deductive, so its formal version uses whole statements as units. The added premises are one standard way to state what such an inference assumes, and other formulations are possible.'
      ]
    }
  }
];
if (typeof module !== 'undefined' && module.exports) module.exports = SEQ_EXAMPLES;

/* The worked example for build mode. Claude wrote these arguments ahead of time.
 * The prover tests them, finds the collisions and does the arithmetic live when the example is shown. */
var SEQ_BUILD_EXAMPLE = {
  input: 'Secondary schools should stop starting lessons before 8:30 in the morning.',
  thesis: {
    reading: 'Secondary schools should stop starting lessons before 8:30 in the morning.',
    formula: 'ShouldEnd(early_start)',
    denial: 'It is not true that secondary schools should stop starting lessons before 8:30 in the morning.'
  },
  vocabulary: [
    { symbol: 'early_start', meaning: 'the practice of starting secondary-school lessons before 8:30 in the morning' },
    { symbol: 'ShouldEnd(p)', meaning: 'schools should end practice p' },
    { symbol: 'CutsSleep(p)', meaning: 'practice p leaves most teenagers short of sleep' },
    { symbol: 'Harms(p)', meaning: 'practice p harms students\' health or learning' },
    { symbol: 'Avoidable(p)', meaning: 'schools can change practice p at an acceptable cost' },
    { symbol: 'LowersAttainment(p)', meaning: 'practice p lowers attendance or grades' },
    { symbol: 'DefeatsPurpose(p)', meaning: 'practice p works against the purpose of a school' },
    { symbol: 'ForcesEarlyWaking(p)', meaning: 'practice p makes most teenagers wake before their body clock is ready' },
    { symbol: 'ImpairsAttention(p)', meaning: 'practice p impairs students\' attention and mood' },
    { symbol: 'BreachesCare(p)', meaning: 'practice p breaches a school\'s duty of care' },
    { symbol: 'ReducesLearning(p)', meaning: 'practice p reduces what students learn' },
    { symbol: 'CanEnd(p)', meaning: 'schools are able to end practice p' },
    { symbol: 'Adapts(p)', meaning: 'students adapt to practice p' }
  ],
  'for': [
    {
      title: 'A harm that can be avoided',
      idea: 'An early start costs teenagers sleep, lost sleep harms them, and the harm can be avoided at an acceptable cost.',
      brief: { sentences: [
        { text: 'Starting lessons before 8:30 leaves most teenagers short of sleep.', says: ['F1.P1'], formula: 'CutsSleep(early_start)' },
        { text: 'Any school practice that leaves most teenagers short of sleep harms their health or learning.', says: ['F1.P2'], formula: 'all p. (CutsSleep(p) -> Harms(p))' },
        { text: 'Schools can move their start time at an acceptable cost.', says: ['F1.P3'], formula: 'Avoidable(early_start)' },
        { text: 'Schools should end any practice that harms students and can be changed at an acceptable cost.', says: ['F1.P4'], formula: 'all p. ((Harms(p) & Avoidable(p)) -> ShouldEnd(p))' },
        { text: 'So secondary schools should stop starting lessons before 8:30 in the morning.', says: ['F1.C'], formula: 'ShouldEnd(early_start)' }
      ] },
      premises: [
        { reading: 'Starting lessons before 8:30 leaves most teenagers short of sleep.', short: 'An early start cuts teenagers\' sleep.', formula: 'CutsSleep(early_start)', kind: 'fact', rating: 'plausible',
          objection: 'Teenagers who are allowed to sleep later may simply go to bed later, so a later start might add little sleep.',
          support: { idea: 'An early start forces teenagers to wake before their body clock is ready, and they cannot make up the sleep at the other end of the night.',
            premises: [
              { reading: 'Starting lessons before 8:30 makes most teenagers wake before their body clock is ready.', short: 'It forces teenagers to wake too early.', formula: 'ForcesEarlyWaking(early_start)', kind: 'fact', rating: 'plausible',
              objection: 'The body clock differs between teenagers, and some wake early without difficulty.' },
              { reading: 'Any practice that makes most teenagers wake before their body clock is ready leaves most of them short of sleep.', short: 'Forced early waking leaves them short of sleep.', formula: 'all p. (ForcesEarlyWaking(p) -> CutsSleep(p))', kind: 'principle', rating: 'plausible',
              objection: 'A teenager who goes to bed early enough could still get a full night of sleep.' }
            ] } },
        { reading: 'Any school practice that leaves most teenagers short of sleep harms their health or learning.', short: 'Whatever cuts their sleep harms them.', formula: 'all p. (CutsSleep(p) -> Harms(p))', kind: 'principle', rating: 'uncontroversial',
          objection: 'The harm from a modest loss of sleep may be small for many students, and some cope with it well.',
          support: { idea: 'Lost sleep impairs attention and mood, and impaired attention and mood are a harm to health or learning.',
            premises: [
              { reading: 'Any practice that leaves most teenagers short of sleep impairs their attention and mood.', short: 'Lost sleep impairs attention and mood.', formula: 'all p. (CutsSleep(p) -> ImpairsAttention(p))', kind: 'principle', rating: 'uncontroversial',
              objection: 'The size of the effect depends on how much sleep is lost.' },
              { reading: 'Any practice that impairs students\' attention and mood harms their health or learning.', short: 'Impaired attention and mood are a harm.', formula: 'all p. (ImpairsAttention(p) -> Harms(p))', kind: 'principle', rating: 'uncontroversial',
              objection: 'A small impairment might make no measurable difference to grades.' }
            ] } },
        { reading: 'Schools can move their start time at an acceptable cost.', short: 'Schools can afford to start later.', formula: 'Avoidable(early_start)', kind: 'fact', rating: 'contestable',
          objection: 'Bus timetables, parents\' working hours, sports and after-school jobs are built around the current start, and changing them is expensive.',
          support: { leaf: true, basis: 'The budgets and timetables of school districts that have already moved their start time would show what the change costs.' } },
        { reading: 'Schools should end any practice that harms students and can be changed at an acceptable cost.', short: 'End what harms students, if it is affordable.', formula: 'all p. ((Harms(p) & Avoidable(p)) -> ShouldEnd(p))', kind: 'value', rating: 'plausible',
          objection: 'A school may reasonably keep a harmful practice if ending it would cause greater harm somewhere else, for example to families\' routines.',
          support: { idea: 'A school owes its students a duty of care, and keeping an avoidable harm in place breaches that duty.',
            premises: [
              { reading: 'Keeping any practice that harms students, when it can be changed at an acceptable cost, breaches a school\'s duty of care.', short: 'Keeping an avoidable harm breaches the duty of care.', formula: 'all p. ((Harms(p) & Avoidable(p)) -> BreachesCare(p))', kind: 'principle', rating: 'plausible',
              objection: 'The duty of care may cover only serious harms, not every harm.' },
              { reading: 'Schools should end any practice that breaches their duty of care.', short: 'End what breaches the duty of care.', formula: 'all p. (BreachesCare(p) -> ShouldEnd(p))', kind: 'value', rating: 'uncontroversial',
              objection: 'Two duties can pull in different directions, and then one of them has to give way.' }
            ] } }
      ]
    },
    {
      title: 'The purpose of a school',
      idea: 'An early start lowers attendance or grades, and a school should not work against its own purpose.',
      brief: { sentences: [
        { text: 'Starting lessons before 8:30 lowers attendance or grades.', says: ['F2.P1'], formula: 'LowersAttainment(early_start)' },
        { text: 'Any practice that lowers attendance or grades works against the purpose of a school.', says: ['F2.P2'], formula: 'all p. (LowersAttainment(p) -> DefeatsPurpose(p))' },
        { text: 'Schools should end any practice that works against their purpose.', says: ['F2.P3'], formula: 'all p. (DefeatsPurpose(p) -> ShouldEnd(p))' },
        { text: 'So secondary schools should stop starting lessons before 8:30 in the morning.', says: ['F2.C'], formula: 'ShouldEnd(early_start)' }
      ] },
      premises: [
        { reading: 'Starting lessons before 8:30 lowers attendance or grades.', short: 'An early start lowers attendance or grades.', formula: 'LowersAttainment(early_start)', kind: 'fact', rating: 'plausible',
          objection: 'The gains measured after a later start are modest and uneven, and other changes made at the same time could explain them.',
          support: { leaf: true, basis: 'Attendance records and grades from the same schools, before and after a change of start time, would settle it.' } },
        { reading: 'Any practice that lowers attendance or grades works against the purpose of a school.', short: 'That works against a school\'s purpose.', formula: 'all p. (LowersAttainment(p) -> DefeatsPurpose(p))', kind: 'principle', rating: 'uncontroversial',
          objection: 'A school has purposes besides attendance and grades, such as preparing students for the hours of working life.',
          support: { idea: 'A school exists so that students learn, and lower attendance or grades mean that they learn less.',
            premises: [
              { reading: 'Any practice that lowers attendance or grades reduces what students learn.', short: 'Lower attendance or grades mean less learning.', formula: 'all p. (LowersAttainment(p) -> ReducesLearning(p))', kind: 'principle', rating: 'plausible',
              objection: 'Grades measure learning imperfectly, so grades can fall while learning does not.' },
              { reading: 'Any practice that reduces what students learn works against the purpose of a school.', short: 'Less learning works against a school\'s purpose.', formula: 'all p. (ReducesLearning(p) -> DefeatsPurpose(p))', kind: 'principle', rating: 'uncontroversial',
              objection: 'A school has other purposes as well, such as care and socialisation.' }
            ] } },
        { reading: 'Schools should end any practice that works against their purpose.', short: 'End what works against the purpose.', formula: 'all p. (DefeatsPurpose(p) -> ShouldEnd(p))', kind: 'value', rating: 'contestable',
          objection: 'Nearly every practice trades one aim off against another, so this principle would condemn far too much.',
          support: { leaf: true, basis: 'This is a basic value about what an institution owes to its own purpose. No observation would settle it.' } }
      ]
    }
  ],
  against: [
    {
      title: 'Ought implies can',
      idea: 'A school is only obliged to make the changes it can afford, and this one costs too much.',
      brief: { sentences: [
        { text: 'Schools cannot move their start time at an acceptable cost.', says: ['A1.P1'], formula: '~Avoidable(early_start)' },
        { text: 'Schools should end a practice only if they can change it at an acceptable cost.', says: ['A1.P2'], formula: 'all p. (ShouldEnd(p) -> Avoidable(p))' },
        { text: 'So it is not true that secondary schools should stop starting lessons before 8:30 in the morning.', says: ['A1.C'], formula: '~ShouldEnd(early_start)' }
      ] },
      premises: [
        { reading: 'Schools cannot move their start time at an acceptable cost.', short: 'Schools cannot afford to start later.', formula: '~Avoidable(early_start)', kind: 'fact', rating: 'contestable',
          objection: 'Some school districts have already moved their start times, which suggests that the cost can be managed.',
          support: { leaf: true, basis: 'The same cost records would settle it: what districts paid for buses, staffing and after-school care when they moved their start time.' } },
        { reading: 'Schools should end a practice only if they can change it at an acceptable cost.', short: 'No duty to end what is unaffordable to change.', formula: 'all p. (ShouldEnd(p) -> Avoidable(p))', kind: 'principle', rating: 'plausible',
          objection: 'If a harm is serious enough, a school should end the practice even at a high cost.',
          support: { idea: 'Nobody is obliged to do what they are unable to do, and a school is able to end a practice only if the change is affordable.',
            premises: [
              { reading: 'If schools should end a practice, then they are able to end it.', short: 'Ought implies can.', formula: 'all p. (ShouldEnd(p) -> CanEnd(p))', kind: 'principle', rating: 'uncontroversial',
              objection: 'Some philosophers hold that a duty can remain even when it cannot be met.' },
              { reading: 'Schools are able to end a practice only if they can change it at an acceptable cost.', short: 'A school can end only what is affordable to change.', formula: 'all p. (CanEnd(p) -> Avoidable(p))', kind: 'principle', rating: 'contestable',
              objection: 'Being able to do something and being able to afford it are different things: a costly change is still possible.' }
            ] } }
      ]
    },
    {
      title: 'No harm, no duty',
      idea: 'If an early start does not harm students, schools have no reason to end it.',
      brief: { sentences: [
        { text: 'Starting lessons before 8:30 does not harm students\' health or learning.', says: ['A2.P1'], formula: '~Harms(early_start)' },
        { text: 'Schools should end a practice only if it harms students\' health or learning.', says: ['A2.P2'], formula: 'all p. (ShouldEnd(p) -> Harms(p))' },
        { text: 'So it is not true that secondary schools should stop starting lessons before 8:30 in the morning.', says: ['A2.C'], formula: '~ShouldEnd(early_start)' }
      ] },
      premises: [
        { reading: 'Starting lessons before 8:30 does not harm students\' health or learning.', short: 'An early start does not harm students.', formula: '~Harms(early_start)', kind: 'fact', rating: 'doubtful',
          objection: 'Sleep researchers and paediatric bodies have linked early starts to lost sleep and poorer health.',
          support: { idea: 'Teenagers adjust their bedtime to the start of the school day, and a practice that students have adjusted to does them no harm.',
            premises: [
              { reading: 'Teenagers adapt to an early start by going to bed earlier.', short: 'Teenagers adapt by going to bed earlier.', formula: 'Adapts(early_start)', kind: 'fact', rating: 'doubtful',
              objection: 'Sleep studies report that most teenagers cannot fall asleep early, whatever time they go to bed.' },
              { reading: 'Any practice that students adapt to does not harm their health or learning.', short: 'What students adapt to does not harm them.', formula: 'all p. (Adapts(p) -> ~Harms(p))', kind: 'principle', rating: 'contestable',
              objection: 'People adapt to many things that still harm them.' }
            ] } },
        { reading: 'Schools should end a practice only if it harms students\' health or learning.', short: 'No duty to end what does no harm.', formula: 'all p. (ShouldEnd(p) -> Harms(p))', kind: 'principle', rating: 'plausible',
          objection: 'A practice could deserve to end for other reasons, such as unfairness or wasted time.',
          support: { leaf: true, basis: 'This is a basic value about the limits of a school\'s duties. No observation would settle it.' } }
      ]
    }
  ]
};
if (typeof module !== 'undefined' && module.exports) module.exports.BUILD_EXAMPLE = SEQ_BUILD_EXAMPLE;
