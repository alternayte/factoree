# Missing facts

Amends `docs/factoree-sdd.md` §8 and §23, `docs/specs/own-proposals-and-parallel-runs.md` and `docs/specs/refiner-agent.md`.

## What it does
Some tickets need a fact that only a person has, such as a phone number. The refiner names that fact, and Factoree asks for it in Linear before anything freezes. The run waits for the reply, and then the refiner proposes again with the answer. Factoree still takes its own proposal for every other open question.

## Decisions
- A question of the refiner can name a missing fact. It then quotes the ticket sentence that needs the fact. — A quote is data that Factoree can check.
- Factoree asks only when the ticket holds that quote. Without it, Factoree takes the proposal of the refiner as before. — A claim of an agent is never evidence, and a run must not stop for a question that the ticket does not raise.
- The refiner names a missing fact only when neither the ticket, the context nor the repository holds it, and a wrong value makes the change wrong. — A choice with a reason stays a decision of Factoree.
- The refiner never asks for a password, a token or a key. — The product stores credentials, and Linear is no place for them.
- Factoree asks before it takes a decision, adds a target or freezes a contract. — The answer can change each of them.
- Each Linear question asks for one fact and quotes the ticket sentence. — SDD §23 permits one focused question at a time.
- One reply answers one question. The run then asks for the next missing fact. — The person sees what each reply is for.
- After the last answer, a fresh refiner session reads the ticket with the questions and the answers. — The checks must hold the real value.
- A criterion can quote an answer as it quotes a ticket sentence. — The person decided it.
- Each answer freezes in the context contract as a human decision. The implementer and the reviewer also get it as a requirement. — The reviewer must see where the value comes from.
- A run asks at most 5 questions, which is the limit of DI-4.6 for all its questions. — The loop must end.
- A question waits at most 24 hours. The run then ends `REFINEMENT_UNRESOLVED` and starts no recovery run. — This is the human wait of `docs/specs/unattended-runs.md`.
- A PR follow-up run does not ask. It takes the proposal and lists it. — Its pull request is already open, and a reply there starts a new run.

## Out
- A question from the implementer, the user validator or the reviewer.
- A product setting that turns the questions off.
- A question about a choice that Factoree can make with a reason.

## How I know it works
- A c-dash ticket that needs a phone number and says "The ticket does not hold the number. Ask me for it." posts one Linear question that quotes the sentence that needs the number, and the run waits in `WAITING_FOR_INPUT`.
- After the reply "+44 20 7946 0000", the same run continues, its pull request shows that number, and a frozen criterion holds it.
- The proof pack lists the answer in the context as a human decision.
- A ticket that leaves only a choice open, such as the place of a line on a page, posts no question.
- A question with no reply for 24 hours ends the run `REFINEMENT_UNRESOLVED`, and no recovery run starts.
