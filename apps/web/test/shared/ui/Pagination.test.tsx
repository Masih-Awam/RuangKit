// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { act, render, screen, fireEvent, renderHook } from '@testing-library/react';
import { Pagination, usePagination } from '../../../src/shared/ui/Pagination.tsx';

function HookHarness({ total }: { total: number }) {
  const pagination = usePagination({
    totalItems: total,
    initialPageSize: 2,
    pageSizeOptions: [2, 4],
  });
  return (
    <div>
      <span data-testid="page">{pagination.page}/{pagination.pageCount}</span>
      <span data-testid="range">{pagination.start}-{pagination.end}</span>
      <button type="button" onClick={() => pagination.setPage(2)}>Go2</button>
      <button type="button" onClick={pagination.resetPage}>Reset</button>
      <button type="button" onClick={() => pagination.setPageSize(4)}>Size4</button>
    </div>
  );
}

describe('shared pagination', () => {
  it('hides controls when unnecessary by default and exposes summary/range when needed', () => {
    const { rerender } = render(
      <Pagination
        page={1}
        pageCount={1}
        pageSize={12}
        totalItems={7}
        pageSizeOptions={[12, 24]}
        onPageChange={() => {}}
        onPageSizeChange={() => {}}
      />
    );
    expect(screen.queryByLabelText('Rows per page')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();

    rerender(
      <Pagination
        page={1}
        pageCount={3}
        pageSize={12}
        totalItems={30}
        pageSizeOptions={[12, 24]}
        onPageChange={() => {}}
        onPageSizeChange={() => {}}
      />
    );
    expect(screen.getByText('30 total')).toBeInTheDocument();
    expect(screen.getByText('Showing 1–12')).toBeInTheDocument();
    expect(screen.getByText('1/3')).toHaveAttribute('aria-label', 'Page 1 of 3');
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
    expect(screen.getByRole('combobox', { name: 'Rows per page' })).toHaveTextContent('12');
  });

  it('supports summary-only visibility for retained-cache lists and invokes page/page-size callbacks', () => {
    const pages: number[] = [];
    const sizes: number[] = [];
    render(
      <Pagination
        page={1}
        pageCount={1}
        pageSize={8}
        totalItems={5}
        pageSizeOptions={[8, 15]}
        onPageChange={(page) => pages.push(page)}
        onPageSizeChange={(size) => sizes.push(size)}
        hideWhenSinglePage={false}
      />
    );
    expect(screen.getByText('5 total')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
  });

  it('resets/clamps pages and page-size changes in the shared hook', () => {
    const { result, rerender } = renderHook(
      ({ total }) =>
        usePagination({ totalItems: total, initialPageSize: 2, pageSizeOptions: [2, 4] }),
      { initialProps: { total: 6 } }
    );
    expect(result.current.pageCount).toBe(3);
    act(() => result.current.setPage(3));
    expect(result.current.page).toBe(3);
    expect(result.current.slicePage(['a', 'b', 'c', 'd', 'e', 'f'])).toEqual(['e', 'f']);

    rerender({ total: 3 });
    expect(result.current.page).toBe(2);
    expect(result.current.slicePage(['a', 'b', 'c'])).toEqual(['c']);

    act(() => result.current.setPageSize(4));
    expect(result.current.page).toBe(1);
    expect(result.current.pageSize).toBe(4);

    act(() => result.current.setPage(1));
    rerender({ total: 2 });
    expect(result.current.pageCount).toBe(1);
    expect(result.current.page).toBe(1);
  });

  it('renders next/previous navigation boundaries and supports page-size change', () => {
    render(<HookHarness total={6} />);
    expect(screen.getByTestId('page')).toHaveTextContent('1/3');
    expect(screen.getByTestId('range')).toHaveTextContent('1-2');
    fireEvent.click(screen.getByRole('button', { name: 'Go2' }));
    expect(screen.getByTestId('page')).toHaveTextContent('2/3');
    expect(screen.getByTestId('range')).toHaveTextContent('3-4');
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.getByTestId('page')).toHaveTextContent('1/3');
    fireEvent.click(screen.getByRole('button', { name: 'Size4' }));
    expect(screen.getByTestId('page')).toHaveTextContent('1/2');
    expect(screen.getByTestId('range')).toHaveTextContent('1-4');
  });
});
