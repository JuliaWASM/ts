export default {
  title: 'Julia/Terminal',
  argTypes: { exampleURL: { control: 'text' } },
  args: { exampleURL: 'http://127.0.0.1:8000/repl/' },
};

export const BrowserTerminal = {
  render({ exampleURL }) {
    const frame = document.createElement('iframe');
    frame.title = 'Julia terminal';
    frame.src = exampleURL;
    frame.width = '900';
    frame.height = '550';
    return frame;
  },
};
