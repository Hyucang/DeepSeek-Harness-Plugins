# Attention Alert

Calls you back when work is done: when a session finishes, or when it stops to ask for your approval or a choice, you get a short chime and a system notification. Switch to another window and get on with something else instead of watching the screen.

## How to use it

1. It is on as soon as it is installed; there is nothing to configure. Before the first use, click anywhere in the window once — it needs one click from you before it may play sound and raise notifications.
2. Then send messages as usual and walk away.
3. When a session finishes, you hear three rising notes and a notification titled Task finished. The sound arrives about a second after the model stops writing; that delay is deliberate, so the same ending is not reported twice.
4. When it is waiting on you — an action needs approval, or a question needs an answer — you hear three quick, higher notes and a notification titled Needs your input.
5. Clicking the notification switches to that session. The window does not raise itself to the front; that is a system limitation, not a fault.

## When it stays quiet on purpose

- You ended the turn yourself with the stop control: no sound. You just stopped it; there is no need to call you.
- A helper session it spawned finished: no sound. Only the whole conversation counts, so ten parallel helpers still produce one chime at the end.
- The same session ends several times in a row within a few seconds: merged into one.
- It just told you that input is needed, and the session ended straight after you answered: no extra Task finished notification.

## What you will see

- The switch in the plugin list: turning it off stops both the chime and the notifications, and nothing else changes.
- The notification itself: click it to jump to that session.
- No panel, no buttons, nothing added to the interface.

## Examples

- In one workspace, ask it to turn this week's scattered notes into a table: one chime when it is ready.
- In another, ask it to run a check script that needs your approval to execute a command: the quicker set of notes calls you.
- Three sessions working on three different things at once: whichever finishes first is the one that chimes.
