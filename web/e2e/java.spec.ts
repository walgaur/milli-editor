// Java is compiled once for all the test cases: each case's result is the program's own, a
// compile error is one compile error, and the file can be called anything.
import { expect, test } from './fixtures';
import { ioMode, openFile } from './helpers';

const code = (sum: string) => `import java.util.*;
class Node { int v; }
public class Main {
  public static void main(String[] args) {
    Scanner in = new Scanner(System.in);
    System.out.println(${sum});
  }
}
`;
const oneCase = (input: string, expected: string) => `[[case]]\ninput = '${input}'\nexpected = '${expected}'\n`;

test('compiled once, then run per test case', async ({ workspace: ws, launch }) => {
  ws.put('two-sum.java', code('in.nextInt() + in.nextInt()'));
  ws.put('broken.java', code('in.nextInt() +'));
  for (const f of ['two-sum', 'broken'])
    ws.put(`.milli/tests/${f}.java.toml`, `format = 1\n\n${oneCase('1 2', '3')}\n${oneCase('3 4', '7')}`);
  const page = await launch();
  const pills = page.locator('.case-pill');
  const count = page.locator('.case-count');

  await openFile(page, 'two-sum.java');
  await ioMode(page, 'tests');
  await expect(pills).toHaveCount(2);
  await page.keyboard.press('Control+Enter');
  await expect(count).toHaveText('2 / 2', { timeout: 20_000 });
  for (const i of [0, 1]) await expect(pills.nth(i)).toHaveAttribute('data-verdict', 'pass');

  // A compile error: said once, with your file's name; no case failed.
  await openFile(page, 'broken.java');
  await expect(pills).toHaveCount(2);
  await page.keyboard.press('Control+Enter');
  await expect(count).toHaveText('Compilation error', { timeout: 20_000 });
  await expect(page.locator('.case-box-pre', { hasText: 'broken.java:6: error' })).toBeVisible();
  for (const i of [0, 1]) await expect(pills.nth(i)).not.toHaveAttribute('data-verdict', 'fail');
});
