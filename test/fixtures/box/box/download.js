// Gives the person a file the box made, as a box that compiles a document would (test/box-browser.test.ts).
// Whether the browser lets it save the file is the frame's `sandbox` to say: `allow-downloads` only for a box that
// declares `download` (spec/box.md, edition 27).
export const save = (name, text) => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
};
