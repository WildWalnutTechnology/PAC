import { msg } from "gt-react";

export const draftGreetings = {
  sun: [msg("Sunday, take your time."), msg("Got an idea? Let’s jot it down.")],
  mon: [msg("Anything new from the weekend?"), msg("Where shall we start this week?")],
  tue: [msg("What caught your eye today?"), msg("Let’s take yesterday’s idea a step further.")],
  wed: [
    msg("Halfway through the week. How’s it going?"),
    msg("Stuck on something? Let’s take a look."),
  ],
  thu: [
    msg("Anything you’ve been meaning to talk about?"),
    msg("What would you like to finish this week?"),
  ],
  fri: [msg("Friday at last."), msg("What would you like to wrap up this week?")],
  sat: [
    msg("Saturday’s for the stories we didn’t get to."),
    msg("Make a little time for your own project."),
  ],
  makeup: [msg("Good to see you today."), msg("What shall we tackle first?")],
  newYear: [
    msg("Happy New Year! What’s on your mind?"),
    msg("What would you love to make happen this year?"),
  ],
  yearEnd: [
    msg("Which day from this year would you live again?"),
    msg("Let’s write the last line of the year."),
  ],
  lunarEve: [
    msg("What’s always on your family’s New Year’s Eve menu?"),
    msg("What would you save on the last page of the year?"),
  ],
  lunar: [
    msg("What’s a New Year tradition in your family?"),
    msg("What idea would you like to take into the new year?"),
  ],
  spring: [
    msg("Heard any good stories over the holiday?"),
    msg("Let’s save that holiday idea as a draft."),
  ],
  qingming: [
    msg("Who or what comes to mind this spring?"),
    msg("Let’s write down a memory worth keeping."),
  ],
  labor: [
    msg("What have you made lately that you’re proud of?"),
    msg("What can I take off your list today?"),
  ],
  dragon: [
    msg("What filling goes in your family’s zongzi?"),
    msg("Shall we wrap up a small task today?"),
  ],
  moon: [
    msg("Who would you like to watch the moon with?"),
    msg("Who would you send a Mid-Autumn greeting to?"),
  ],
  national: [
    msg("Where would you like to go for the holiday?"),
    msg("Shall we plan a holiday outing?"),
  ],
  canada: [msg("Happy Canada Day!"), msg("Shall we plan a Canada Day outing?")],
  valentine: [
    msg("Who could use a kind word today?"),
    msg("Shall we write someone a little note?"),
  ],
  women: [msg("Who’s a woman you’ve learned from?"), msg("Let’s put that thank-you into words.")],
  eid: [msg("Eid Mubarak! What’s on the menu today?"), msg("Shall we write an Eid greeting?")],
  easter: [
    msg("Happy Easter! How are you spending the day?"),
    msg("Shall we make an Easter card?"),
  ],
  mother: [
    msg("Whose words of advice have stayed with you?"),
    msg("What memory would you put in a card?"),
  ],
  father: [
    msg("What did someone teach you to do by hand?"),
    msg("Shall we write down that family story?"),
  ],
  diwali: [
    msg("Happy Diwali! Which lights are your favorite?"),
    msg("Shall we make a Diwali card for a friend?"),
  ],
  halloween: [msg("Got a spooky story for tonight?"), msg("Let’s make something a little spooky.")],
  thanks: [
    msg("What’s one small thing you’re thankful for?"),
    msg("Let’s write that thank-you note."),
  ],
  xmasEve: [msg("What’s on your Christmas Eve playlist?"), msg("One last Christmas note to send?")],
  xmas: [
    msg("Merry Christmas! Any little surprises today?"),
    msg("Let’s find a caption for today’s memories."),
  ],
} as const;
